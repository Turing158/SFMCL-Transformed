#!/usr/bin/env bash
# An isolated game test for macOS VMs with the Apple software OpenGL renderer.
set -euo pipefail
work="$RUNNER_TEMP/glfw-software"
mkdir -p "$work"
cd "$work"
curl --fail --location --retry 3 https://codeload.github.com/glfw/glfw/tar.gz/refs/tags/3.4 -o glfw.tar.gz
echo 'c038d34200234d071fae9345bc455e4a8f2f544ab60150765d7704e08f3dac01  glfw.tar.gz' | shasum -a 256 -c -
tar -xzf glfw.tar.gz
python3 - <<'PY'
from pathlib import Path

source = Path("glfw-3.4/src/nsgl_context.m")
text = source.read_text()
accelerated = "ADD_ATTRIB(NSOpenGLPFAAccelerated);"
assert text.count(accelerated) == 1
source.write_text("#include <OpenGL/CGLRenderers.h>\n" + text.replace(
    accelerated, "SET_ATTRIB(NSOpenGLPFARendererID, kCGLRendererGenericFloatID);"))
PY
cmake -S glfw-3.4 -B build -DBUILD_SHARED_LIBS=ON -DGLFW_BUILD_EXAMPLES=OFF \
  -DGLFW_BUILD_TESTS=OFF -DGLFW_BUILD_DOCS=OFF -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$work/install"
cmake --build build --parallel 3
cmake --install build
library="$work/install/lib/libglfw.3.dylib"
test -s "$library"
shasum -a 256 "$library" > "$RUNNER_TEMP/evidence/software-glfw.sha256"
echo "SFMCL_TEST_SOFTWARE_GLFW=$library" >> "$GITHUB_ENV"
