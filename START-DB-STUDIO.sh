#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"

pause_if_tty() {
  if [[ -t 0 ]]; then
    read -r -p "Nhấn Enter để đóng cửa sổ..." || true
  fi
}

OS_NAME="$(uname -s)"
ARCH_NAME="$(uname -m)"
if [[ "$OS_NAME" != "Linux" || "$ARCH_NAME" != "x86_64" ]]; then
  echo "Bản RC này dành cho Linux x86_64 (Ubuntu 24.04 LTS hoặc tương đương). Nền tảng hiện tại: $OS_NAME $ARCH_NAME."
  pause_if_tty
  exit 1
fi

export DBSTUDIO_APP_DIR="$APP_DIR"
if ! source "$APP_DIR/scripts/setup-bootstrap.sh"; then
  pause_if_tty
  exit 1
fi

exec "$DBSTUDIO_NODE_BIN" "$APP_DIR/scripts/release-launcher.mjs" "$@"
