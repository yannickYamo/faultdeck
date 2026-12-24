#!/bin/sh
set -eu
src=${LLAMA_CPP:?Set LLAMA_CPP to the llama.cpp source checkout}
lib="$src/build/bin"
g++ -O2 -std=c++17 -I"$src/include" -I"$src/ggml/include" experiment/choice.cpp -L"$lib" -Wl,-rpath,"$lib" -lllama -lggml -lggml-base -o experiment/choice
