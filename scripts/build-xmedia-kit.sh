#!/usr/bin/env bash
# Build xmedia-kit engine for Linux (Docker target)
# Run this on a Linux machine or in a Linux Docker container
# Output: xmedia-kit-linux/ directory with bin/, lib/, include/

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
ENGINE_DIR="$ROOT_DIR/product/xmedia/engine"
BUILD_DIR="$ENGINE_DIR/build-linux"
INSTALL_DIR="$ROOT_DIR/xmedia-kit-linux"

echo "Building xmedia-kit for Linux..."
echo "Engine dir: $ENGINE_DIR"
echo "Build dir: $BUILD_DIR"
echo "Install dir: $INSTALL_DIR"

# Clean previous build
rm -rf "$BUILD_DIR" "$INSTALL_DIR"
mkdir -p "$BUILD_DIR" "$INSTALL_DIR"

# Configure
cmake -S "$ENGINE_DIR" -B "$BUILD_DIR" \
    -DCMAKE_BUILD_TYPE=Release \
    -DBUILD_SHARED_LIBS=ON \
    -DCMAKE_INSTALL_PREFIX="$INSTALL_DIR" \
    -DCMAKE_CXX_STANDARD=20 \
    -DCMAKE_CXX_STANDARD_REQUIRED=ON

# Build
cmake --build "$BUILD_DIR" --parallel $(nproc)

# Install
cmake --install "$BUILD_DIR"

# Verify
echo "=== Build artifacts ==="
ls -la "$INSTALL_DIR/"
echo ""
ls -la "$INSTALL_DIR/bin/" 2>/dev/null || true
echo ""
ls -la "$INSTALL_DIR/lib/" 2>/dev/null || true

echo "=== Build complete ==="
echo "Artifacts in: $INSTALL_DIR"
echo "Copy this directory to Docker build context for Studio image."