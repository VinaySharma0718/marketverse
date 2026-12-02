#!/bin/sh
# Builds the MERIDIAN engine with g++ (Linux/macOS/Docker). Output: engine/build/
set -e
cd "$(dirname "$0")"
mkdir -p build
FLAGS="-O2 -std=c++17 -Wall -Wextra -DNDEBUG -Iinclude -pthread"
${CXX:-g++} $FLAGS src/main.cpp -o build/meridian
${CXX:-g++} $FLAGS tests/test_engine.cpp -o build/meridian_tests
echo "Built engine/build/meridian and engine/build/meridian_tests"
