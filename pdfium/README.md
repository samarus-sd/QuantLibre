# PDFium for QuantLibre

QuantLibre reads PDF files with a WebAssembly build of [PDFium](https://pdfium.googlesource.com/pdfium/) (BSD-3-Clause). The build in `src/cad/pdfium/vendor/` is made from PDFium branch `chromium/8206` at commit `9469fd74` (pinned in `build.sh`) plus one added source file, `src/ql_extract.cpp` (with `src/ql_extract.h`), which extracts a whole page in one call. No PDFium file is changed; the added file is only listed in `fpdfsdk/BUILD.gn`. The build uses the scripts of [pdfium-binaries](https://github.com/bblanchon/pdfium-binaries) (MIT) at a fixed commit.

## Build

Requires Docker. From the repository root (about 2 GB of sources go into the volume):

```
docker volume create ql-pdfium
docker run -d --name ql-pdfium-build -v ql-pdfium:/work -v "$PWD":/host ubuntu:24.04 sleep infinity
docker exec ql-pdfium-build bash /host/pdfium/build.sh
```

After a change to `src/ql_extract.cpp`, `bash /host/pdfium/build.sh ours` rebuilds and links only. The build writes:

- `src/cad/pdfium/vendor/pdfium-ql.mjs` and `.wasm`: the module the application loads;
- `public/licenses/pdfium.txt`: the licences of PDFium, the libraries linked into it and the emscripten runtime;
- `pdfium/out/`: a build with every PDFium function, also for Node (not used by the application).

On Windows, run the `docker` commands from PowerShell (Git Bash rewrites the `/host/...` paths unless `MSYS_NO_PATHCONV=1` is set).
