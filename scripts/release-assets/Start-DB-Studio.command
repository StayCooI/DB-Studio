#!/bin/sh
set -u
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
NODE_BIN="$SCRIPT_DIR/runtime/node"
LAUNCHER="$SCRIPT_DIR/app/launcher.mjs"

if [ "$(id -u)" = "0" ]; then
  echo "[DB Studio] Lỗi bảo mật: Không chạy DB Studio bằng quyền root / sudo."
  if [ -t 0 ] && [ "${DBSTUDIO_NO_PROMPT:-0}" != "1" ]; then
    printf "Nhấn Enter để đóng cửa sổ..."
    read -r _
  fi
  exit 1
fi

if [ ! -x "$NODE_BIN" ]; then
  echo "[DB Studio] Lỗi: Không tìm thấy Node.js runtime tại \"$NODE_BIN\"."
  echo "Vui lòng giải nén toàn bộ thư mục từ file ZIP gốc trước khi chạy."
  if [ -t 0 ] && [ "${DBSTUDIO_NO_PROMPT:-0}" != "1" ]; then
    printf "Nhấn Enter để đóng cửa sổ..."
    read -r _
  fi
  exit 1
fi

if [ ! -f "$LAUNCHER" ]; then
  echo "[DB Studio] Lỗi: Không tìm thấy \"$LAUNCHER\"."
  echo "Vui lòng giải nén toàn bộ thư mục từ file ZIP gốc trước khi chạy."
  if [ -t 0 ] && [ "${DBSTUDIO_NO_PROMPT:-0}" != "1" ]; then
    printf "Nhấn Enter để đóng cửa sổ..."
    read -r _
  fi
  exit 1
fi

"$NODE_BIN" "$LAUNCHER" "$@"
EXIT_CODE=$?
if [ "$EXIT_CODE" -ne 0 ] && [ -t 0 ] && [ "${DBSTUDIO_NO_PROMPT:-0}" != "1" ]; then
  echo ""
  printf "Nhấn Enter để đóng cửa sổ..."
  read -r _
fi
exit "$EXIT_CODE"
