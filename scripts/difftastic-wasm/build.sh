#!/usr/bin/env bash
set -euo pipefail

VERSION=0.72.0
WASI_SDK=25
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-$here/../../src/screens/files/semdiff/difft.wasm.gz}
work=$(mktemp -d)

curl -sL "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-$WASI_SDK/wasi-sdk-$WASI_SDK.0-x86_64-linux.tar.gz" | tar xz -C "$work"
sdk="$work/wasi-sdk-$WASI_SDK.0-x86_64-linux"
git clone -q --depth 1 --branch "$VERSION" https://github.com/Wilfred/difftastic "$work/difftastic"
cd "$work/difftastic"
git apply "$here/wasi.patch"
rustup target add wasm32-wasip1 --toolchain "$(sed -n 's/^channel = "\(.*\)"/\1/p' rust-toolchain.toml)"

export CC_wasm32_wasip1="$sdk/bin/clang"
export CXX_wasm32_wasip1="$sdk/bin/clang++"
export AR_wasm32_wasip1="$sdk/bin/llvm-ar"
export CFLAGS_wasm32_wasip1="--sysroot=$sdk/share/wasi-sysroot -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_MMAN"
export CXXFLAGS_wasm32_wasip1="--sysroot=$sdk/share/wasi-sysroot -fno-exceptions"
export RUSTFLAGS="-C link-arg=-zstack-size=16777216"
cargo build --release -j "${JOBS:-2}" --target wasm32-wasip1

"$sdk/bin/llvm-strip" -o "$work/difft.wasm" target/wasm32-wasip1/release/difft.wasm
gzip -9 -n -c "$work/difft.wasm" > "$out"
rm -rf "$work"
ls -l "$out"
