#!/bin/bash -eu
# Collects the licences of PDFium, of the libraries linked into it and of the emscripten runtime into
# public/licenses/pdfium.txt (shipped with the application). Run by build.sh after a build.
cd /work/pdfium-binaries
SRC=$PWD/pdfium
rm -rf staging/licenses
if ! log=$(PDFium_SOURCE_DIR=$SRC PDFium_BUILD_DIR=$SRC/out bash steps/08-licenses.sh 2>&1); then
  echo "$log" >&2
  echo "licenses.sh: steps/08-licenses.sh failed; public/licenses/pdfium.txt was not changed" >&2
  exit 1
fi
DIR=staging/licenses
OUT=/host/public/licenses/pdfium.txt
EMSCRIPTEN=$SRC/third_party/emsdk/upstream/emscripten/LICENSE
[ -f "$DIR/pdfium.txt" ] && [ -f "$EMSCRIPTEN" ] || { echo "licenses.sh: licence files not found" >&2; exit 1; }
mkdir -p "$(dirname "$OUT")"
section() { printf '\n==============================================================================\n%s\n==============================================================================\n\n' "$1"; }
# written next to the file and moved in place: a failure leaves the old one
{
  printf 'PDFium WebAssembly build used by QuantLibre to read PDF files, and the libraries\nlinked into it. Their licence texts follow.\n'
  # PDFium first, then the libraries in name order
  section pdfium
  cat "$DIR/pdfium.txt"
  for f in $(ls "$DIR" | grep -v '^pdfium\.txt$' | sort); do
    section "${f%.*}"
    cat "$DIR/$f"
  done
  section 'emscripten (runtime and system libraries: musl, libc++, compiler-rt)'
  cat "$EMSCRIPTEN"
} > "$OUT.tmp"
mv "$OUT.tmp" "$OUT"
wc -c "$OUT"
