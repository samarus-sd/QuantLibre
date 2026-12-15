#!/bin/bash -eu
# Builds the PDFium WebAssembly module used to read PDF files (src/cad/pdfium/vendor/) inside an Ubuntu 24.04
# container, with the build scripts of bblanchon/pdfium-binaries (gclient, GN, emscripten) and one added source
# file (pdfium/src/ql_extract.cpp, listed in fpdfsdk/BUILD.gn). No other PDFium file is changed.
#
# The repository is mounted at /host, the build tree lives in a volume at /work:
#   docker volume create ql-pdfium
#   docker run -d --name ql-pdfium-build -v ql-pdfium:/work -v <repository>:/host ubuntu:24.04 sleep infinity
#   docker exec ql-pdfium-build bash /host/pdfium/build.sh [step]
#
# step: all (default: checkout and build) | checkout | ours (copy our source again, rebuild and link)
# Output: src/cad/pdfium/vendor/pdfium-ql.{mjs,wasm}, public/licenses/pdfium.txt, pdfium/out/ (full build).
STEP=${1:-all}
BRANCH=${PDFIUM_BRANCH:-chromium/8206}
# the PDFium commit of that branch the module is built from (a release branch still moves)
REVISION=${PDFIUM_REVISION:-9469fd74d12d2ed03cbbf600962d95cb032bf7b9}
# the build scripts at the version this module was built with
BINARIES_REPO=https://github.com/bblanchon/pdfium-binaries.git
BINARIES_COMMIT=e70c28b09ea0bd74b72f8a2f846d325e5c2c9982
HERE=/host/pdfium
export DEBIAN_FRONTEND=noninteractive

if ! command -v git >/dev/null || ! command -v sudo >/dev/null; then
  apt-get update -qq
  apt-get install -y -qq git curl python3 xz-utils lsb-release patch sudo file bzip2 >/dev/null
fi

mkdir -p /work && cd /work
if [ ! -d pdfium-binaries ]; then
  git clone -q "$BINARIES_REPO" pdfium-binaries
  git -C pdfium-binaries checkout -q "$BINARIES_COMMIT"
fi
cd /work/pdfium-binaries

export PDFium_TARGET_OS=emscripten PDFium_TARGET_CPU=wasm PDFium_BRANCH="$BRANCH" PDFium_BUILD_TYPE=static
export PDFium_SOURCE_DIR=$PWD/pdfium PDFium_BUILD_DIR=$PWD/pdfium/out DEPOT_TOOLS_WIN_TOOLCHAIN=0
add_path() { [ -f .path ] && while read -r p; do export PATH="$p:$PATH"; done < .path; return 0; }

if [ "$STEP" = all ] || [ "$STEP" = checkout ]; then
  rm -f .path .env
  bash -eux steps/00-environment.sh
  bash -eux steps/01-install.sh; add_path
  # the checkout step syncs the head of the branch: here the pinned commit instead
  sed 's|-r "origin/${PDFium_BRANCH:-main}"|-r "${PDFium_REVISION:?}"|' steps/02-checkout.sh > /tmp/02-checkout.sh
  if ! grep -q PDFium_REVISION /tmp/02-checkout.sh; then echo "steps/02-checkout.sh changed: pin the revision again" >&2; exit 1; fi
  PDFium_REVISION="$REVISION" bash -eux /tmp/02-checkout.sh
  bash -eux steps/03-patch.sh
  bash -eux steps/04-install-extras.sh; add_path
  [ "$STEP" = checkout ] && exit 0
fi
add_path

HEAD_REV=$(git -C "$PDFium_SOURCE_DIR" rev-parse HEAD)
if [ "$HEAD_REV" != "$REVISION" ]; then
  echo "PDFium is at $HEAD_REV, not the pinned $REVISION: run the checkout step" >&2
  exit 1
fi

# our source: copied into fpdfsdk and listed in fpdfsdk/BUILD.gn (once)
cp "$HERE"/src/ql_*.cpp "$PDFium_SOURCE_DIR/fpdfsdk/"
cp "$HERE"/src/ql_*.h "$PDFium_SOURCE_DIR/public/"
if ! grep -q ql_extract.cpp "$PDFium_SOURCE_DIR/fpdfsdk/BUILD.gn"; then
  sed -i '0,/"fpdf_view.cpp",/s//"fpdf_view.cpp",\n    "ql_extract.cpp",/' "$PDFium_SOURCE_DIR/fpdfsdk/BUILD.gn"
fi
grep -q ql_extract.cpp "$PDFium_SOURCE_DIR/fpdfsdk/BUILD.gn"

[ -f "$PDFium_BUILD_DIR/args.gn" ] || bash -eux steps/05-configure.sh
time ninja -C "$PDFium_BUILD_DIR" pdfium

bash "$HERE/link.sh" "$PDFium_BUILD_DIR/obj/libpdfium.a"
bash "$HERE/licenses.sh"
