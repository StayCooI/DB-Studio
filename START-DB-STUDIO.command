#!/bin/bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"

if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
  echo "Bản RC này dành cho macOS ARM64. Nền tảng hiện tại: $(uname -s) $(uname -m)."
  if [[ -t 0 ]]; then read -r -p "Nhấn Enter để đóng cửa sổ..." || true; fi
  exit 1
fi

export DBSTUDIO_APP_DIR="$APP_DIR"
if ! source "$APP_DIR/scripts/setup-bootstrap.sh"; then
  if [[ -t 0 ]]; then read -r -p "Nhấn Enter để đóng cửa sổ..." || true; fi
  exit 1
fi

exec "$DBSTUDIO_NODE_BIN" "$APP_DIR/scripts/release-launcher.mjs" "$@"
