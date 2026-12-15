// QuantLibre: one-call page extraction (see public/ql_extract.h for the buffer layout).
// Walks CPDF_Page objects directly; renders nothing and changes no PDFium file.

#include "public/ql_extract.h"

#include <algorithm>
#include <cmath>
#include <memory>
#include <optional>
#include <tuple>
#include <cstring>
#include <map>
#include <string>
#include <vector>

#include "core/fpdfapi/font/cpdf_font.h"
#include "core/fpdfapi/page/cpdf_clippath.h"
#include "core/fpdfapi/page/cpdf_color.h"
#include "core/fpdfapi/page/cpdf_colorstate.h"
#include "core/fpdfapi/page/cpdf_contentmarkitem.h"
#include "core/fpdfapi/page/cpdf_contentmarks.h"
#include "core/fpdfapi/page/cpdf_form.h"
#include "core/fpdfapi/page/cpdf_formobject.h"
#include "core/fpdfapi/page/cpdf_generalstate.h"
#include "core/fpdfapi/page/cpdf_dib.h"
#include "core/fpdfapi/page/cpdf_image.h"
#include "core/fpdfapi/page/cpdf_imageobject.h"
#include "core/fpdfapi/page/cpdf_colorspace.h"
#include "core/fpdfapi/page/cpdf_function.h"
#include "core/fpdfapi/page/cpdf_page.h"
#include "core/fpdfapi/page/cpdf_pattern.h"
#include "core/fpdfapi/page/cpdf_shadingpattern.h"
#include "core/fpdfapi/page/cpdf_pageobject.h"
#include "core/fpdfapi/page/cpdf_path.h"
#include "core/fpdfapi/page/cpdf_pathobject.h"
#include "core/fpdfapi/page/cpdf_shadingobject.h"
#include "core/fpdfapi/page/cpdf_textobject.h"
#include "core/fpdfapi/parser/cpdf_array.h"
#include "core/fpdfapi/parser/cpdf_dictionary.h"
#include "core/fpdfapi/parser/cpdf_document.h"
#include "core/fpdfapi/parser/cpdf_number.h"
#include "core/fpdfapi/parser/cpdf_object.h"
#include "core/fpdfapi/parser/cpdf_reference.h"
#include "core/fpdfapi/parser/cpdf_stream.h"
#include "constants/annotation_flags.h"
#include "core/fpdfdoc/cpdf_annot.h"
#include "core/fpdfdoc/cpdf_annotlist.h"
#include "core/fxcrt/fx_system.h"
#include "core/fxge/cfx_face.h"
#include "core/fxge/cfx_fillrenderoptions.h"
#include "core/fxge/cfx_font.h"
#include "core/fxge/fx_fontencoding.h"
#include "core/fxge/cfx_graphstate.h"
#include "core/fxge/dib/cfx_dibitmap.h"
#include "core/fxge/dib/fx_dib.h"
#include "fpdfsdk/cpdfsdk_helpers.h"

namespace {

constexpr uint32_t kMagic = 0x47504C51;  // "QLPG"
constexpr uint32_t kVersion = 2;
enum : uint32_t { kPath = 1, kText = 2, kImage = 3, kShading = 4, kForm = 5, kFormEnd = 6, kClip = 7 };

std::vector<uint32_t> g_buf;
std::string g_json;
std::string g_doc_json;

// ---- JSON ----------------------------------------------------------------------------------------------
void JsonString(std::string& out, const std::string& s) {
  out += '"';
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char tmp[8];
          snprintf(tmp, sizeof(tmp), "\\u%04x", c);
          out += tmp;
        } else {
          out += static_cast<char>(c);
        }
    }
  }
  out += '"';
}

void JsonNumber(std::string& out, double v) {
  if (!std::isfinite(v)) { out += "null"; return; }
  char tmp[32];
  // integers (colours, object numbers) exactly, other numbers to float precision
  if (v == std::floor(v) && std::fabs(v) < 9.0e15) snprintf(tmp, sizeof(tmp), "%.0f", v);
  else snprintf(tmp, sizeof(tmp), "%.9g", v);
  out += tmp;
}

std::string Utf8(const WideString& w) {
  ByteString b = w.ToUTF8();
  return std::string(b.c_str(), b.GetLength());
}

// Serialises a PDF object. References are followed while follow_refs > 0 (each level spends one), else
// written as {"ref":n}. Streams are written as their dictionary plus "stream":true.
void JsonObject(std::string& out, const CPDF_Object* obj, int follow_refs, int depth) {
  if (!obj || depth > 12) { out += "null"; return; }
  if (const CPDF_Reference* ref = obj->AsReference()) {
    RetainPtr<const CPDF_Object> target = ref->GetDirect();
    const CPDF_Dictionary* td = target ? target->AsDictionary() : nullptr;
    const bool group = td && (td->GetNameFor("Type") == "OCG" || td->GetNameFor("Type") == "OCMD");
    if (follow_refs <= 0 || group) {  // optional content groups stay references
      out += "{\"ref\":";
      JsonNumber(out, ref->GetRefObjNum());
      out += '}';
      return;
    }
    JsonObject(out, target.Get(), follow_refs - 1, depth + 1);
    return;
  }
  if (const CPDF_Number* n = obj->AsNumber()) { JsonNumber(out, n->GetNumber()); return; }
  if (obj->IsBoolean()) { out += obj->GetString() == "true" ? "true" : "false"; return; }
  if (obj->IsName()) {
    ByteString s = obj->GetString();
    JsonString(out, "/" + std::string(s.c_str(), s.GetLength()));
    return;
  }
  if (obj->IsString()) { JsonString(out, Utf8(obj->GetUnicodeText())); return; }
  if (const CPDF_Array* arr = obj->AsArray()) {
    out += '[';
    CPDF_ArrayLocker locker(arr);
    bool first = true;
    for (const auto& item : locker) {
      if (!first) out += ',';
      first = false;
      JsonObject(out, item.Get(), follow_refs, depth + 1);
    }
    out += ']';
    return;
  }
  const CPDF_Dictionary* dict = obj->AsDictionary();
  const CPDF_Stream* stream = obj->AsStream();
  if (stream) dict = stream->GetDict().Get();
  if (dict) {
    out += '{';
    CPDF_DictionaryLocker locker(dict);
    bool first = true;
    for (const auto& it : locker) {
      if (!first) out += ',';
      first = false;
      JsonString(out, std::string(it.first.c_str(), it.first.GetLength()));
      out += ':';
      JsonObject(out, it.second.Get(), follow_refs, depth + 1);
    }
    if (stream) out += first ? "\"stream\":true" : ",\"stream\":true";
    out += '}';
    return;
  }
  out += "null";
}

// ---- buffer helpers ------------------------------------------------------------------------------------
inline void PushF(float v) {
  uint32_t w;
  memcpy(&w, &v, 4);
  g_buf.push_back(w);
}
inline void PushMatrix(const CFX_Matrix& m) {
  PushF(m.a); PushF(m.b); PushF(m.c); PushF(m.d); PushF(m.e); PushF(m.f);
}
inline uint32_t Rgba(FX_COLORREF ref, float alpha) {
  const uint32_t a = static_cast<uint32_t>(std::lround(std::fmin(std::fmax(alpha, 0.f), 1.f) * 255));
  return (ref & 0xff) | (ref & 0xff00) | (ref & 0xff0000) | (a << 24);  // r | g<<8 | b<<16 | a<<24
}

void PushPoints(const std::vector<CFX_Path::Point>& pts, const CFX_Matrix& m) {
  for (const auto& p : pts) {
    const CFX_PointF q = m.Transform(p.point_);
    PushF(q.x);
    PushF(q.y);
  }
  const size_t words = (pts.size() + 3) / 4;
  const size_t base = g_buf.size();
  g_buf.resize(base + words, 0);
  for (size_t i = 0; i < pts.size(); ++i) {
    uint32_t t = pts[i].type_ == CFX_Path::Point::Type::kLine ? 0 : pts[i].type_ == CFX_Path::Point::Type::kBezier ? 1 : 2;
    if (pts[i].close_figure_) t |= 4;
    g_buf[base + i / 4] |= t << (8 * (i % 4));
  }
}

// ---- page walk -----------------------------------------------------------------------------------------
struct ClipKey {
  CPDF_ClipPath clip;
  CFX_Matrix matrix;
  uint32_t parent;
  uint32_t id;
};

// A layer: an optional content group or membership dictionary, or the layer of an annotation subtype.
struct Layer {
  const CPDF_Dictionary* dict;
  std::string annot;  // subtype of the annotations on it (dict is null)
};

// Paint of a gradient or pattern: kind 2 axial, 3 radial, 1/4-7 other shadings (no colours), 8 tiling pattern.
struct Paint {
  int kind = 0;
  bool has_colors = false;
  uint32_t c0 = 0, c1 = 0;  // RGBA at the start and the end of the gradient
  float angle = 0;          // direction start -> end on the page, radians
  bool operator<(const Paint& o) const {
    return std::tie(kind, has_colors, c0, c1, angle) < std::tie(o.kind, o.has_colors, o.c0, o.c1, o.angle);
  }
};

std::unique_ptr<CPDF_AnnotList> g_annots;     // keeps annotation appearances (and their images) alive
std::vector<const CPDF_PageObject*> g_images;
RetainPtr<const CPDF_Dictionary> g_page_resources;  // for named colour spaces of the page's pictures

// Pixels of an image stream as its dictionary states them (nothing decoded).
int64_t StatedPixels(const CPDF_Dictionary* d) {
  if (!d) return 0;
  const int64_t w = d->GetIntegerFor("Width");
  const int64_t h = d->GetIntegerFor("Height");
  return w > 0 && h > 0 ? w * h : 0;
}

// Coverage (0-255) of pixel x of a scanline of a mask: 1 bit (a stencil) or 8-bit grey (a soft mask), either with
// or without a palette; anything else covers fully.
int Coverage(const CFX_DIBBase& m, pdfium::span<const uint8_t> row, int x) {
  const int bits = m.GetBPP();
  if (bits == 8) return m.HasPalette() ? static_cast<int>(m.GetPaletteArgb(row[x]) & 0xFF) : row[x];
  if (bits == 1) {
    const int bit = (row[x / 8] >> (7 - x % 8)) & 1;
    return m.HasPalette() ? static_cast<int>(m.GetPaletteArgb(bit) & 0xFF) : bit * 255;
  }
  return 255;
}

int64_t PixelsOf(const CFX_DIBBase* d) {
  return d ? static_cast<int64_t>(d->GetWidth()) * d->GetHeight() : 0;
}

// A decoded picture without a mask, in the formats FPDFImageObj_GetBitmap gives (no palettes).
RetainPtr<CFX_DIBitmap> PlainBitmap(const RetainPtr<CFX_DIBBase>& src) {
  switch (src->GetFormat()) {
    case FXDIB_Format::k1bppMask:
    case FXDIB_Format::k8bppMask:
      return src->ConvertTo(FXDIB_Format::k8bppRgb);
    case FXDIB_Format::k1bppRgb:
      return src->ConvertTo(src->HasPalette() ? FXDIB_Format::kBgr : FXDIB_Format::k8bppRgb);
    case FXDIB_Format::k8bppRgb:
    case FXDIB_Format::kBgr:
    case FXDIB_Format::kBgrx:
    case FXDIB_Format::kBgra:
      return src->HasPalette() ? src->ConvertTo(FXDIB_Format::kBgr) : src->Realize();
    default:
      return nullptr;
  }
}

struct Walker {
  std::map<const void*, uint32_t> layer_ids;  // dictionary, or a subtype string interned in annot_keys
  std::vector<Layer> layers;
  std::map<std::string, std::string> annot_keys;
  std::map<const CPDF_Font*, uint32_t> font_ids;
  std::vector<RetainPtr<CPDF_Font>> fonts;
  std::map<std::vector<float>, uint32_t> dash_ids;
  std::vector<std::vector<float>> dashes;
  std::map<Paint, uint32_t> paint_ids;
  std::vector<Paint> paints;
  std::vector<ClipKey> clip_cache;  // recent clips; consecutive objects usually share one
  uint32_t clip_count = 0;
  uint32_t form_count = 0;
  std::vector<std::string> multi;   // text items whose Unicode has more than one code unit
  size_t paths = 0, texts = 0, chars = 0, images = 0, shadings = 0, forms = 0, points = 0, annots = 0;

  uint32_t LayerOfDict(const CPDF_Dictionary* dict) {
    auto it = layer_ids.find(dict);
    if (it != layer_ids.end()) return it->second;
    layers.push_back({dict, {}});
    const uint32_t id = static_cast<uint32_t>(layers.size());
    layer_ids[dict] = id;
    return id;
  }

  uint32_t LayerOfAnnot(const std::string& subtype) {
    const std::string& key = annot_keys.emplace(subtype, subtype).first->second;
    auto it = layer_ids.find(&key);
    if (it != layer_ids.end()) return it->second;
    layers.push_back({nullptr, subtype});
    const uint32_t id = static_cast<uint32_t>(layers.size());
    layer_ids[&key] = id;
    return id;
  }

  // innermost OC mark of the object, else the inherited layer
  uint32_t LayerOf(const CPDF_PageObject* obj, uint32_t inherited) {
    const CPDF_ContentMarks* marks = obj->GetContentMarks();
    for (size_t i = marks->CountItems(); i-- > 0;) {
      const CPDF_ContentMarkItem* item = marks->GetItem(i);
      if (item->GetName() != "OC") continue;
      RetainPtr<const CPDF_Dictionary> dict = item->GetParam();
      if (dict) return LayerOfDict(dict.Get());
    }
    return inherited;
  }

  uint32_t ClipOf(const CPDF_PageObject* obj, const CFX_Matrix& parent_matrix, uint32_t parent_clip) {
    const CPDF_ClipPath& clip = obj->clip_path();
    if (!clip.HasRef() || (clip.GetPathCount() == 0 && clip.GetTextCount() == 0)) return parent_clip;
    for (const ClipKey& k : clip_cache) {
      if (k.parent == parent_clip && k.clip == clip && k.matrix == parent_matrix) return k.id;
    }
    const uint32_t id = ++clip_count;
    g_buf.push_back(kClip);
    g_buf.push_back(id);
    g_buf.push_back(parent_clip);
    g_buf.push_back(static_cast<uint32_t>(clip.GetPathCount()));
    g_buf.push_back(static_cast<uint32_t>(clip.GetTextCount()));
    for (size_t i = 0; i < clip.GetPathCount(); ++i) {
      CPDF_Path path = clip.GetPath(i);
      const auto& pts = path.GetPoints();
      g_buf.push_back(static_cast<uint32_t>(clip.GetClipType(i)));
      g_buf.push_back(static_cast<uint32_t>(pts.size()));
      PushPoints(pts, parent_matrix);
    }
    if (clip_cache.size() >= 16) clip_cache.erase(clip_cache.begin());
    clip_cache.push_back({clip, parent_matrix, parent_clip, id});
    return id;
  }

  uint32_t DashOf(const CFX_GraphState& gs, float scale) {
    std::vector<float> d = gs.GetLineDashArray();
    if (d.empty()) return 0;
    bool any = false;
    for (float& v : d) {
      v = std::fmax(0.f, v) * scale;
      any = any || v > 0;
    }
    if (!any) return 0;  // all zero: a solid line
    d.push_back(gs.GetLineDashPhase() * scale);
    auto it = dash_ids.find(d);
    if (it != dash_ids.end()) return it->second;
    dashes.push_back(d);
    const uint32_t id = static_cast<uint32_t>(dashes.size());
    dash_ids[d] = id;
    return id;
  }

  uint32_t PaintId(const Paint& p) {
    auto it = paint_ids.find(p);
    if (it != paint_ids.end()) return it->second;
    paints.push_back(p);
    const uint32_t id = static_cast<uint32_t>(paints.size());
    paint_ids[p] = id;
    return id;
  }

  // Colours at both ends of an axial or radial shading (as PDFium's renderer evaluates them), and the
  // direction of its axis on the page.
  uint32_t ShadingPaint(CPDF_ShadingPattern* sp, const CFX_Matrix& to_page) {
    if (!sp) return 0;
    if (!sp->GetCS() && !sp->Load()) return 0;
    Paint p;
    p.kind = static_cast<int>(sp->GetShadingType());
    RetainPtr<const CPDF_Object> obj = sp->GetShadingObject();
    const CPDF_Dictionary* dict = obj ? obj->GetDict().Get() : nullptr;
    RetainPtr<CPDF_ColorSpace> cs = sp->GetCS();
    if (dict && cs && (p.kind == kAxialShading || p.kind == kRadialShading)) {
      float t0 = 0, t1 = 1;
      if (RetainPtr<const CPDF_Array> d = dict->GetArrayFor("Domain")) {
        t0 = d->GetFloatAt(0);
        t1 = d->GetFloatAt(1);
      }
      uint32_t outputs = 0;
      for (const auto& f : sp->GetFuncs()) outputs += f ? f->OutputCount() : 0;
      const uint32_t count = std::max<uint32_t>({outputs, cs->ComponentCount(), 1});
      bool ok = !sp->GetFuncs().empty();
      auto eval = [&](float t) -> uint32_t {
        std::vector<float> result(count, 0.f);
        pdfium::span<float> rest = pdfium::span(result);
        for (const auto& f : sp->GetFuncs()) {
          if (!f) continue;
          std::optional<uint32_t> n = f->Call(pdfium::span_from_ref(t), rest);
          if (!n.has_value()) {
            ok = false;
            break;
          }
          rest = rest.subspan(n.value());
        }
        auto rgb = cs->GetRGBOrZerosOnError(result);
        auto byte = [](float v) { return static_cast<uint32_t>(std::lround(std::fmin(std::fmax(v, 0.f), 1.f) * 255)); };
        return byte(rgb.red) | (byte(rgb.green) << 8) | (byte(rgb.blue) << 16) | (255u << 24);
      };
      p.c0 = eval(t0);
      p.c1 = eval(t1);
      p.has_colors = ok;
      if (RetainPtr<const CPDF_Array> c = dict->GetArrayFor("Coords")) {
        const bool radial = p.kind == kRadialShading;
        const CFX_PointF a = to_page.Transform(CFX_PointF(c->GetFloatAt(0), c->GetFloatAt(1)));
        const CFX_PointF b = to_page.Transform(CFX_PointF(c->GetFloatAt(radial ? 3 : 2), c->GetFloatAt(radial ? 4 : 3)));
        p.angle = std::atan2(b.y - a.y, b.x - a.x);
      }
    }
    return PaintId(p);
  }

  uint32_t FillPaint(const CPDF_PageObject* obj, const CFX_Matrix& parent) {
    const CPDF_ColorState& cs = obj->color_state();
    if (!cs.HasFillColor() || !cs.GetFillColor()->IsPattern()) return 0;
    RetainPtr<CPDF_Pattern> pattern = cs.GetFillColor()->GetPattern();
    if (!pattern) return 0;
    if (CPDF_ShadingPattern* sp = pattern->AsShadingPattern()) return ShadingPaint(sp, pattern->pattern_to_form() * parent);
    Paint p;
    p.kind = 8;
    return PaintId(p);
  }

  // glyph -> Unicode from the font program's own Unicode cmap (fonts with neither ToUnicode nor a usable
  // encoding: PDF.js recovers such text the same way). Built once per font; the face's selected charmap is
  // restored so PDFium's own glyph lookup is unchanged.
  std::map<const CPDF_Font*, std::map<uint32_t, uint32_t>> reverse_cmaps;

  uint32_t RecoverUnicode(const RetainPtr<CPDF_Font>& font, uint32_t char_code) {
    auto it = reverse_cmaps.find(font.Get());
    if (it == reverse_cmaps.end()) {
      std::map<uint32_t, uint32_t> rev;
      RetainPtr<CFX_Face> face = font->GetFont()->GetFace();
      if (face && font->IsEmbedded()) {
        const CFX_Face::CharMap saved = face->GetCurrentCharMap();
        if (face->SelectCharMap(fxge::FontEncoding::kUnicode)) {
          for (const auto& ci : face->GetCharCodesAndIndices(0x10FFFF)) {
            // a symbol (3,0) cmap lists codes as U+F000 + byte: take the byte
            uint32_t u = ci.char_code;
            if (u >= 0xF020 && u <= 0xF0FF) u -= 0xF000;
            if (ci.glyph_index && !rev.count(ci.glyph_index)) rev[ci.glyph_index] = u;
          }
        }
        face->SetCharMap(saved);
      }
      it = reverse_cmaps.emplace(font.Get(), std::move(rev)).first;
    }
    if (it->second.empty()) return 0;
    bool vert = false;
    const int glyph = font->GlyphFromCharCode(char_code, &vert);
    if (glyph <= 0) return 0;
    auto g = it->second.find(static_cast<uint32_t>(glyph));
    return g == it->second.end() ? 0 : g->second;
  }

  uint32_t FontOf(const RetainPtr<CPDF_Font>& font) {
    if (!font) return 0;
    auto it = font_ids.find(font.Get());
    if (it != font_ids.end()) return it->second;
    fonts.push_back(font);
    const uint32_t id = static_cast<uint32_t>(fonts.size());
    font_ids[font.Get()] = id;
    return id;
  }

  void Path(const CPDF_PathObject* p, const CFX_Matrix& parent, uint32_t layer, uint32_t clip, uint32_t form) {
    const auto& pts = p->path().GetPoints();
    if (pts.empty()) return;
    const CFX_Matrix m = p->matrix() * parent;
    const float scale = std::sqrt(std::fabs(m.a * m.d - m.b * m.c));
    const CPDF_ColorState& cs = p->color_state();
    const CPDF_GeneralState& gen = p->general_state();
    uint32_t flags = 0;
    if (p->stroke()) flags |= 1;
    if (p->filltype() == CFX_FillRenderOptions::FillType::kEvenOdd) flags |= 2;
    if (p->filltype() == CFX_FillRenderOptions::FillType::kWinding) flags |= 4;
    const bool fill_pattern = cs.HasFillColor() && cs.GetFillColor()->IsPattern();
    if (fill_pattern) flags |= 8;
    if (cs.HasStrokeColor() && cs.GetStrokeColor()->IsPattern()) flags |= 16;
    const float fa = gen.HasRef() ? gen.GetFillAlpha() : 1.f;
    const float sa = gen.HasRef() ? gen.GetStrokeAlpha() : 1.f;
    if (fa < 1.f) flags |= 32;
    if (sa < 1.f) flags |= 64;
    g_buf.push_back(kPath);
    g_buf.push_back(static_cast<uint32_t>(pts.size()));
    g_buf.push_back(flags);
    g_buf.push_back(Rgba(cs.HasRef() ? cs.GetStrokeColorRef() : 0, sa));
    g_buf.push_back(Rgba(cs.HasRef() ? cs.GetFillColorRef() : 0, fa));
    PushF(p->graph_state().GetLineWidth() * scale);
    g_buf.push_back(layer);
    g_buf.push_back(clip);
    g_buf.push_back(form);
    g_buf.push_back(p->stroke() ? DashOf(p->graph_state(), scale) : 0);
    // the paint is looked up before the points are written: it may not add words, but keep the order plain
    const size_t paint_at = g_buf.size();
    g_buf.push_back(0);
    PushPoints(pts, m);
    if (fill_pattern && (flags & 6)) g_buf[paint_at] = FillPaint(p, p->matrix() * parent);
    ++paths;
    points += pts.size();
  }

  void Text(const CPDF_TextObject* t, const CFX_Matrix& parent, uint32_t layer, uint32_t clip, uint32_t form) {
    const size_t n = t->CountItems();
    if (!n) return;
    RetainPtr<CPDF_Font> font = t->GetFont();
    const CFX_Matrix m = t->GetTextMatrix() * parent;
    const CPDF_ColorState& cs = t->color_state();
    const CPDF_GeneralState& gen = t->general_state();
    g_buf.push_back(kText);
    const size_t head = g_buf.size();
    g_buf.push_back(0);
    g_buf.push_back(layer);
    g_buf.push_back(clip);
    g_buf.push_back(form);
    g_buf.push_back(Rgba(cs.HasRef() ? cs.GetFillColorRef() : 0, gen.HasRef() ? gen.GetFillAlpha() : 1.f));
    g_buf.push_back(FontOf(font));
    g_buf.push_back(static_cast<uint32_t>(t->GetTextRenderMode()));
    PushF(t->GetFontSize());
    PushMatrix(m);
    const size_t end_at = g_buf.size();
    PushF(0);
    PushF(0);
    uint32_t written = 0;
    float end_x = 0;
    for (size_t i = 0; i < n; ++i) {
      const CPDF_TextObject::Item item = t->GetItemInfo(i);
      if (item.char_code_ == CPDF_Font::kInvalidCharCode) continue;  // kerning entry
      uint32_t u = 0;
      if (font) {
        WideString w = font->UnicodeFromCharCode(item.char_code_);
        if (w.GetLength() == 1) {
          u = w[0];
        } else if (w.GetLength() > 1) {
          u = 0xFFFFFFFE;
          multi.push_back(Utf8(w));
        }
        if (!u && item.char_code_) {
          const uint32_t r = RecoverUnicode(font, item.char_code_);
          u = r ? (0x40000000u | r)                   // recovered from the font program's cmap
                : (0x80000000u | item.char_code_);    // no Unicode at all: the raw code
        }
      }
      const CFX_PointF o = m.Transform(item.origin_);
      g_buf.push_back(u);
      PushF(o.x);
      PushF(o.y);
      ++written;
      end_x = item.origin_.x + (font ? t->GetCharWidth(item.char_code_) : 0.f);
    }
    const CFX_PointF e = m.Transform(CFX_PointF(end_x, 0));
    float ex = e.x, ey = e.y;
    memcpy(&g_buf[end_at], &ex, 4);
    memcpy(&g_buf[end_at + 1], &ey, 4);
    g_buf[head] = written;
    ++texts;
    chars += written;
  }

  void Walk(const CPDF_PageObjectHolder* holder, const CFX_Matrix& parent, uint32_t layer_in, uint32_t clip_in,
            uint32_t form_in, int depth) {
    for (const auto& owned : *holder) {
      const CPDF_PageObject* obj = owned.get();
      if (!obj || !obj->IsActive()) continue;
      const uint32_t layer = LayerOf(obj, layer_in);
      const uint32_t clip = ClipOf(obj, parent, clip_in);
      if (const CPDF_PathObject* p = obj->AsPath()) {
        Path(p, parent, layer, clip, form_in);
      } else if (const CPDF_TextObject* t = obj->AsText()) {
        Text(t, parent, layer, clip, form_in);
      } else if (const CPDF_ImageObject* im = obj->AsImage()) {
        g_buf.push_back(kImage);
        g_buf.push_back(layer);
        g_buf.push_back(clip);
        g_buf.push_back(form_in);
        g_buf.push_back(static_cast<uint32_t>(g_images.size()));
        g_images.push_back(obj);
        PushMatrix(im->matrix() * parent);
        ++images;
      } else if (const CPDF_ShadingObject* sh = obj->AsShading()) {
        const CFX_FloatRect r = parent.TransformRect(obj->GetRect());
        g_buf.push_back(kShading);
        g_buf.push_back(layer);
        g_buf.push_back(clip);
        g_buf.push_back(form_in);
        const size_t paint_at = g_buf.size();
        g_buf.push_back(0);
        PushF(r.left); PushF(r.bottom); PushF(r.right); PushF(r.top);
        g_buf[paint_at] = ShadingPaint(const_cast<CPDF_ShadingPattern*>(sh->pattern()), sh->matrix() * parent);
        ++shadings;
      } else if (const CPDF_FormObject* f = obj->AsForm()) {
        if (depth > 32) continue;
        const CFX_Matrix m = f->form_matrix() * parent;
        const uint32_t instance = ++form_count;
        RetainPtr<const CPDF_Stream> stream = f->form()->GetStream();
        g_buf.push_back(kForm);
        g_buf.push_back(stream ? stream->GetObjNum() : 0);
        g_buf.push_back(instance);
        g_buf.push_back(layer);
        g_buf.push_back(clip);
        PushMatrix(m);
        Walk(f->form(), m, layer, clip, instance, depth + 1);
        g_buf.push_back(kFormEnd);
        ++forms;
      }
    }
  }

  // Normal appearance of each annotation that would be drawn, placed as PDFium's renderer places it
  // (CPDF_Annot::DrawAppearance): its form's BBox fitted to the annotation rectangle.
  void WalkAnnotations(CPDF_Page* page, const CFX_Matrix& page_matrix) {
    g_annots = std::make_unique<CPDF_AnnotList>(page);
    for (size_t i = 0; i < g_annots->Count(); ++i) {
      CPDF_Annot* annot = g_annots->GetAt(i);
      if (!annot || annot->IsHidden() || annot->GetSubtype() == CPDF_Annot::Subtype::POPUP) continue;
      CPDF_Form* form = annot->GetAPForm(page, CPDF_Annot::AppearanceMode::kNormal);
      if (!form) continue;
      const CFX_Matrix form_matrix = form->GetDict()->GetMatrixFor("Matrix");
      const CFX_FloatRect form_bbox = form_matrix.TransformRect(form->GetDict()->GetRectFor("BBox"));
      CFX_Matrix m;
      m.MatchRect(annot->GetRect(), form_bbox);
      if ((annot->GetFlags() & pdfium::annotation_flags::kNoRotate) && page->GetPageRotation() != 0) {
        const float ox = annot->GetRect().Left();
        const float oy = annot->GetRect().Top();
        m.Concat({1, 0, 0, 1, -ox, -oy});
        m.Rotate(FXSYS_PI / 2 * page->GetPageRotation());
        m.Concat({1, 0, 0, 1, ox, oy});
      }
      // the form's /Matrix is already in its objects (PDFium's content parser applies it)
      m = m * page_matrix;
      RetainPtr<const CPDF_Dictionary> oc = annot->GetAnnotDict()->GetDictFor("OC");
      ByteString sub = CPDF_Annot::AnnotSubtypeToString(annot->GetSubtype());
      const uint32_t layer = oc ? LayerOfDict(oc.Get()) : LayerOfAnnot(std::string(sub.c_str(), sub.GetLength()));
      Walk(form, m, layer, 0, 0, 1);
      ++annots;
    }
  }

  void WriteJson(const CPDF_Page* page) {
    std::string& j = g_json;
    j.clear();
    j += "{\"layers\":[";
    for (size_t i = 0; i < layers.size(); ++i) {
      if (i) j += ',';
      j += "{\"id\":";
      JsonNumber(j, i + 1);
      const CPDF_Dictionary* d = layers[i].dict;
      if (!d) {
        j += ",\"type\":\"Annot\",\"name\":";
        JsonString(j, layers[i].annot);
        j += '}';
        continue;
      }
      j += ",\"obj\":";
      JsonNumber(j, d->GetObjNum());
      j += ",\"type\":";
      ByteString type = d->GetNameFor("Type");
      JsonString(j, std::string(type.c_str(), type.GetLength()));
      j += ",\"name\":";
      JsonString(j, Utf8(d->GetUnicodeTextFor("Name")));
      if (type == "OCMD") {  // membership dictionary: its groups (by object number), policy, expression
        j += ",\"ocgs\":";
        JsonObject(j, d->GetObjectFor("OCGs").Get(), 0, 0);
        j += ",\"p\":";
        JsonObject(j, d->GetObjectFor("P").Get(), 0, 0);
        j += ",\"ve\":";
        JsonObject(j, d->GetObjectFor("VE").Get(), 0, 0);
      }
      j += '}';
    }
    j += "],\"fonts\":[";
    for (size_t i = 0; i < fonts.size(); ++i) {
      if (i) j += ',';
      const CPDF_Font* f = fonts[i].Get();
      j += "{\"name\":";
      ByteString n = f->GetBaseFontName();
      JsonString(j, std::string(n.c_str(), n.GetLength()));
      j += ",\"vertical\":";
      j += f->IsVertWriting() ? "true" : "false";
      j += ",\"type3\":";
      j += f->IsType3Font() ? "true" : "false";
      j += ",\"embedded\":";
      j += f->IsEmbedded() ? "true" : "false";
      j += ",\"flags\":";
      JsonNumber(j, f->GetFontFlags());
      j += '}';
    }
    j += "],\"dashes\":[";
    for (size_t i = 0; i < dashes.size(); ++i) {
      if (i) j += ',';
      j += '[';
      for (size_t k = 0; k < dashes[i].size(); ++k) {
        if (k) j += ',';
        JsonNumber(j, dashes[i][k]);
      }
      j += ']';
    }
    j += "],\"paints\":[";
    for (size_t i = 0; i < paints.size(); ++i) {
      if (i) j += ',';
      const Paint& p = paints[i];
      j += "{\"kind\":";
      JsonNumber(j, p.kind);
      if (p.has_colors) {
        j += ",\"c0\":";
        JsonNumber(j, p.c0);
        j += ",\"c1\":";
        JsonNumber(j, p.c1);
        j += ",\"angle\":";
        JsonNumber(j, p.angle);
      }
      j += '}';
    }
    j += "],\"rotate\":";
    JsonNumber(j, page->GetPageRotation());
    j += ",\"pageMatrix\":[";
    const CFX_Matrix& pm = page->GetPageMatrix();
    const float pmv[] = {pm.a, pm.b, pm.c, pm.d, pm.e, pm.f};
    for (size_t i = 0; i < 6; ++i) {
      if (i) j += ',';
      JsonNumber(j, pmv[i]);
    }
    j += "],\"vp\":";
    JsonObject(j, page->GetDict()->GetObjectFor("VP").Get(), 4, 0);
    j += ",\"multi\":[";
    for (size_t i = 0; i < multi.size(); ++i) {
      if (i) j += ',';
      JsonString(j, multi[i]);
    }
    j += "],\"stats\":{";
    const std::pair<const char*, size_t> stats[] = {
        {"paths", paths}, {"points", points}, {"texts", texts}, {"chars", chars}, {"images", images},
        {"shadings", shadings}, {"forms", forms}, {"clips", clip_count}, {"annots", annots}, {"words", g_buf.size()}};
    for (size_t i = 0; i < std::size(stats); ++i) {
      if (i) j += ',';
      JsonString(j, stats[i].first);
      j += ':';
      JsonNumber(j, stats[i].second);
    }
    j += "}}";
  }
};

}  // namespace

FPDF_EXPORT int FPDF_CALLCONV FPDF_QL_ExtractPage(FPDF_PAGE fpdf_page, int flags) {
  g_buf.clear();
  g_json.clear();
  g_images.clear();
  g_annots.reset();
  g_page_resources.Reset();
  CPDF_Page* page = CPDFPageFromFPDFPage(fpdf_page);
  if (!page) return 0;
  g_page_resources = page->GetPageResources();
  g_buf.reserve(1 << 16);
  g_buf.push_back(kMagic);
  g_buf.push_back(kVersion);
  PushF(page->GetPageWidth());
  PushF(page->GetPageHeight());
  Walker w;
  // user space -> the page as shown: crop box origin, /Rotate, y up
  const CFX_Matrix page_matrix = page->GetPageMatrix();
  w.Walk(page, page_matrix, 0, 0, 0, 0);
  if (!(flags & 1)) w.WalkAnnotations(page, page_matrix);
  w.WriteJson(page);
  return static_cast<int>(g_buf.size());
}

FPDF_EXPORT const unsigned int* FPDF_CALLCONV FPDF_QL_GetBuffer() {
  return g_buf.data();
}

FPDF_EXPORT const char* FPDF_CALLCONV FPDF_QL_GetJson() {
  return g_json.c_str();
}

FPDF_EXPORT FPDF_PAGEOBJECT FPDF_CALLCONV FPDF_QL_GetImageObject(int index) {
  if (index < 0 || static_cast<size_t>(index) >= g_images.size()) return nullptr;
  return FPDFPageObjectFromCPDFPageObject(const_cast<CPDF_PageObject*>(g_images[index]));
}

FPDF_EXPORT FPDF_BITMAP FPDF_CALLCONV FPDF_QL_GetImageBitmap(int index, int max_pixels, int* too_big) {
  if (too_big) *too_big = 0;
  if (index < 0 || static_cast<size_t>(index) >= g_images.size()) return nullptr;
  const CPDF_ImageObject* obj = g_images[index]->AsImage();
  RetainPtr<CPDF_Image> image = obj ? obj->GetImage() : nullptr;
  if (!image) return nullptr;
  // sizes first, from the dictionaries: a picture too large is never decoded (WebAssembly memory only grows)
  RetainPtr<const CPDF_Dictionary> dict = image->GetDict();
  int64_t pixels = static_cast<int64_t>(std::max(image->GetPixelWidth(), 0)) * std::max(image->GetPixelHeight(), 0);
  if (dict) {
    for (const char* key : {"SMask", "Mask"}) {
      RetainPtr<const CPDF_Stream> mask = dict->GetStreamFor(key);
      if (mask) pixels = std::max(pixels, StatedPixels(mask->GetDict().Get()));
    }
  }
  if (pixels <= 0) return nullptr;
  if (pixels > max_pixels) {
    if (too_big) *too_big = 1;
    return nullptr;
  }
  // decoded with its mask (soft mask, stencil mask, colour key), as the renderer loads it
  RetainPtr<CPDF_DIB> src = image->CreateNewDIB();
  CPDF_DIB::LoadState state = src->StartLoadDIBBase(true, nullptr, g_page_resources.Get(), CPDF_ColorSpace::Family::kUnknown, true, CFX_Size());
  while (state == CPDF_DIB::LoadState::kContinue) state = src->ContinueLoadDIBBase(nullptr);
  if (state != CPDF_DIB::LoadState::kSuccess) return nullptr;
  RetainPtr<CPDF_DIB> mask = src->DetachMask();
  // the sizes again as decoded: a JPEG has the size of its own header (read by now, nothing unpacked yet)
  if (PixelsOf(src.Get()) > max_pixels || PixelsOf(mask.Get()) > max_pixels) {
    if (too_big) *too_big = 1;
    return nullptr;
  }
  if (src->IsMaskFormat()) {
    // a stencil (/ImageMask true): the object's fill colour where it paints, transparent elsewhere
    const CPDF_ColorState& cs = obj->color_state();
    const FX_COLORREF fill = cs.HasRef() ? cs.GetFillColorRef() : 0;  // r | g<<8 | b<<16
    const int w = src->GetWidth();
    const int h = src->GetHeight();
    auto out = pdfium::MakeRetain<CFX_DIBitmap>();
    if (w <= 0 || h <= 0 || !out->Create(w, h, FXDIB_Format::kBgra)) return nullptr;
    for (int y = 0; y < h; ++y) {
      pdfium::span<const uint8_t> row = src->GetScanline(y);
      pdfium::span<uint8_t> d = out->GetWritableScanline(y);
      for (int x = 0; x < w; ++x) {
        d[x * 4] = static_cast<uint8_t>(fill >> 16);
        d[x * 4 + 1] = static_cast<uint8_t>(fill >> 8);
        d[x * 4 + 2] = static_cast<uint8_t>(fill);
        d[x * 4 + 3] = static_cast<uint8_t>(Coverage(*src, row, x));
      }
    }
    return FPDFBitmapFromCFXDIBitmap(out.Leak());
  }
  RetainPtr<CFX_DIBitmap> bitmap = PlainBitmap(src);
  if (bitmap && mask) {
    // BGRA with the mask's coverage multiplied into the alpha (ConvertTo makes only BGR and 8-bit grey)
    const int w = bitmap->GetWidth();
    const int h = bitmap->GetHeight();
    const FXDIB_Format format = bitmap->GetFormat();
    const int bpp = bitmap->GetBPP() / 8;
    auto out = pdfium::MakeRetain<CFX_DIBitmap>();
    if (!out->Create(w, h, FXDIB_Format::kBgra)) return nullptr;
    // a mask of another size is resampled to the picture's
    RetainPtr<CFX_DIBitmap> m = mask->GetWidth() == w && mask->GetHeight() == h ? mask->Realize() : mask->StretchTo(w, h, FXDIB_ResampleOptions(), nullptr);
    // a stencil mask comes as 1 bit, a soft mask as 8-bit grey (with or without a palette)
    const bool sized = m && m->GetWidth() == w && m->GetHeight() == h;
    for (int y = 0; y < h; ++y) {
      pdfium::span<const uint8_t> s = bitmap->GetScanline(y);
      pdfium::span<uint8_t> d = out->GetWritableScanline(y);
      pdfium::span<const uint8_t> ms = sized ? m->GetScanline(y) : pdfium::span<const uint8_t>();
      for (int x = 0; x < w; ++x) {
        const size_t i = static_cast<size_t>(x) * bpp;
        const uint8_t b = s[i];
        const uint8_t g = bpp == 1 ? b : s[i + 1];
        const uint8_t r = bpp == 1 ? b : s[i + 2];
        const int a = format == FXDIB_Format::kBgra ? s[i + 3] : 255;
        const int ma = sized ? Coverage(*m, ms, x) : 255;
        d[x * 4] = b;
        d[x * 4 + 1] = g;
        d[x * 4 + 2] = r;
        d[x * 4 + 3] = static_cast<uint8_t>(a * ma / 255);
      }
    }
    bitmap = out;
  }
  if (!bitmap || bitmap->HasPalette()) return nullptr;
  return FPDFBitmapFromCFXDIBitmap(bitmap.Leak());
}

FPDF_EXPORT const char* FPDF_CALLCONV FPDF_QL_GetDocumentJson(FPDF_DOCUMENT document) {
  g_doc_json.clear();
  CPDF_Document* doc = CPDFDocumentFromFPDFDocument(document);
  if (!doc || !doc->GetRoot()) return "{}";
  std::string& j = g_doc_json;
  RetainPtr<const CPDF_Dictionary> oc = doc->GetRoot()->GetDictFor("OCProperties");
  j += "{\"pages\":";
  JsonNumber(j, doc->GetPageCount());
  j += ",\"ocProperties\":";
  // groups stay {"ref":n}; /D (the default configuration with /Order, /ON, /OFF, /Locked, /RBGroups) is
  // usually direct
  JsonObject(j, oc.Get(), 3, 0);
  j += ",\"ocgs\":{";
  if (oc) {
    RetainPtr<const CPDF_Array> groups = oc->GetArrayFor("OCGs");
    bool first = true;
    if (groups) {
      CPDF_ArrayLocker locker(groups.Get());
      for (const auto& item : locker) {
        const CPDF_Reference* ref = item->AsReference();
        RetainPtr<const CPDF_Object> direct = item->GetDirect();
        const CPDF_Dictionary* d = direct ? direct->AsDictionary() : nullptr;
        if (!ref || !d) continue;
        if (!first) j += ',';
        first = false;
        JsonString(j, std::to_string(ref->GetRefObjNum()));
        j += ':';
        JsonString(j, Utf8(d->GetUnicodeTextFor("Name")));
      }
    }
  }
  j += "}}";
  return g_doc_json.c_str();
}

FPDF_EXPORT void FPDF_CALLCONV FPDF_QL_Release() {
  std::vector<uint32_t>().swap(g_buf);
  std::string().swap(g_json);
  std::string().swap(g_doc_json);
  std::vector<const CPDF_PageObject*>().swap(g_images);
  g_page_resources.Reset();
  g_annots.reset();
}
