#!/usr/bin/env bash
# 编译 WASM 前向内核（需要 clang + lld：apt-get install -y clang lld）
set -e
cd "$(dirname "$0")"
clang --target=wasm32 -O3 -msimd128 -nostdlib \
  -Wl,--no-entry -Wl,--export-all -Wl,--allow-undefined \
  -Wl,--initial-memory=1048576 \
  -o rnn_kernel.wasm rnn_kernel.c
ls -l rnn_kernel.wasm
