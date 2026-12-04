#!/usr/bin/env bash
set -euo pipefail

REV=${RUST_GLANCER_REV:?set RUST_GLANCER_REV}
WASI_SDK=25
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-$PWD/rust-glancer-wasm.tar.gz}
work=$(mktemp -d)

curl -fsSL "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-$WASI_SDK/wasi-sdk-$WASI_SDK.0-x86_64-linux.tar.gz" | tar xz -C "$work"
sdk="$work/wasi-sdk-$WASI_SDK.0-x86_64-linux"

git init -q "$work/rust-glancer"
cd "$work/rust-glancer"
git fetch -q --depth 1 https://github.com/rust-glancer/rust-glancer "$REV"
git checkout -q FETCH_HEAD
git apply "$here/wasi.patch"
cp -r "$here/crate" crates/wasm
sed -i 's|^  "crates/rust-glancer",$|  "crates/rust-glancer",\n  "crates/wasm",|' Cargo.toml
toolchain=$(sed -n 's/^channel = "\(.*\)"/\1/p' rust-toolchain.toml)
rustup toolchain install "$toolchain" --profile minimal --target wasm32-wasip1
cargo fetch
ajika=$(find "${CARGO_HOME:-$HOME/.cargo}/registry/src" -maxdepth 1 -mindepth 1 -type d | head -1)/ajika_storage-0.2.1
cp -r "$ajika" "$work/ajika_storage"
patch -d "$work/ajika_storage" -p1 < "$here/ajika_storage.patch"
printf '\n[patch.crates-io]\najika_storage = { path = "%s" }\n' "$work/ajika_storage" >> Cargo.toml

export CC_wasm32_wasip1="$sdk/bin/clang"
export AR_wasm32_wasip1="$sdk/bin/llvm-ar"
export CFLAGS_wasm32_wasip1="--sysroot=$sdk/share/wasi-sysroot -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_MMAN"
export RUSTFLAGS="-C link-arg=-zstack-size=8388608"
cargo build --release -j "${JOBS:-4}" --target wasm32-wasip1 -p rust-glancer-wasm

mkdir -p "$work/stage"
"$sdk/bin/llvm-strip" -o "$work/stage/rust-glancer.wasm" target/wasm32-wasip1/release/rust_glancer_wasm.wasm
tar --owner=0 --group=0 --numeric-owner --sort=name --mtime=@0 -C "$work/stage" -cf - . | gzip -9n > "$out"
rm -rf "$work"
ls -l "$out"
