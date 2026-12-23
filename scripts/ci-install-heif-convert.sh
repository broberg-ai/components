#!/usr/bin/env bash
# F042.6 — @broberg/media-transform's tests run the real heif-convert, and are red without it in CI.
# Newer Ubuntu keeps the HEVC decoder in a plugin of its own; older ones have it built in.
set -euo pipefail
if command -v heif-convert >/dev/null; then exit 0; fi
sudo apt-get update -qq
plugin=""
if apt-cache show libheif-plugin-libde265 >/dev/null 2>&1; then plugin=libheif-plugin-libde265; fi
sudo apt-get install -y -qq --no-install-recommends libheif-examples $plugin
command -v heif-convert
