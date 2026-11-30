#!/bin/sh
# Downloads the local vision models (Animation Engine A9) and verifies them.
#   Depth Anything V2 Small, quantised ONNX (Apache-2.0)  → depth-anything-v2-small.onnx (~27 MB)
#   BiRefNet_lite ONNX (MIT)                               → birefnet-lite.onnx           (~224 MB)
# Target: $VISION_MODELS_DIR, default <repo>/models/vision (gitignored).
# Idempotent: a file already present with the right sha256 is kept. Run at
# Docker build time, never at runtime in production.
set -eu
cd "$(dirname "$0")/.."
DIR="${VISION_MODELS_DIR:-$(pwd)/models/vision}"
mkdir -p "$DIR"

sha() { sha256sum "$1" | cut -d' ' -f1; }

fetch() {
  name="$1"; url="$2"; want="$3"
  out="$DIR/$name"
  if [ -f "$out" ] && [ "$(sha "$out")" = "$want" ]; then
    echo "[vision] $name present (sha256 ok)"
    return
  fi
  echo "[vision] downloading $name"
  curl -fL --retry 3 -o "$out.part" "$url"
  got="$(sha "$out.part")"
  if [ "$got" != "$want" ]; then
    rm -f "$out.part"
    echo "[vision] $name: sha256 mismatch (got $got, want $want)" >&2
    exit 1
  fi
  mv "$out.part" "$out"
  echo "[vision] $name ok"
}

# sha256 as recorded by Hugging Face (LFS oid), checked 2026-11-30.
fetch depth-anything-v2-small.onnx \
  https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model_quantized.onnx \
  fcf51f1b230362b28690bb9d1809bf0431f29cad20534e3f589bd7285547f20d
fetch birefnet-lite.onnx \
  https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/main/onnx/model.onnx \
  5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333
