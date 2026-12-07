#!/usr/bin/env bash
# Zero-Node POSIX bootstrapper for DB Studio v1.0.0 (macOS ARM64 & Linux x86_64).
# Sources/resolves compatible Node.js 24 LTS & MySQL 8.4 without requiring Node preinstalled.
set -euo pipefail

APP_DIR="${DBSTUDIO_APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
MANIFEST_ENV="${DBSTUDIO_MANIFEST_ENV_OVERRIDE:-$APP_DIR/scripts/runtime-manifest.env}"
if [[ ! -f "$MANIFEST_ENV" ]]; then
  echo "[DB Studio] Thiếu runtime-manifest.env tại $MANIFEST_ENV." >&2
  exit 1
fi
# shellcheck disable=SC1090
source "$MANIFEST_ENV"

OS_NAME="$(uname -s)"
ARCH_NAME="$(uname -m)"
if [[ "$OS_NAME" == "Darwin" && "$ARCH_NAME" == "arm64" ]]; then
  TARGET="macos-arm64"
  REQ_NODE_ARCH="arm64"
  NODE_VER="$MACOS_ARM64_NODE_VERSION"
  NODE_FILE="$MACOS_ARM64_NODE_FILENAME"
  NODE_URL="$MACOS_ARM64_NODE_URL"
  NODE_BYTES="$MACOS_ARM64_NODE_SIZE_BYTES"
  NODE_SHA256="$MACOS_ARM64_NODE_SHA256"
  MYSQL_VER="$MACOS_ARM64_MYSQL_VERSION"
  MYSQL_URL="$MACOS_ARM64_MYSQL_URL"
  MYSQL_BYTES="$MACOS_ARM64_MYSQL_SIZE_BYTES"
  MYSQL_SHA256="$MACOS_ARM64_MYSQL_SHA256"
  TAR_EXTRACT_FLAGS="-xzf"
  TAR_LIST_FLAGS="-tzf"
elif [[ "$OS_NAME" == "Linux" && "$ARCH_NAME" == "x86_64" ]]; then
  TARGET="linux-x64"
  REQ_NODE_ARCH="x64"
  NODE_VER="$LINUX_X64_NODE_VERSION"
  NODE_FILE="$LINUX_X64_NODE_FILENAME"
  NODE_URL="$LINUX_X64_NODE_URL"
  NODE_BYTES="$LINUX_X64_NODE_SIZE_BYTES"
  NODE_SHA256="$LINUX_X64_NODE_SHA256"
  MYSQL_VER="$LINUX_X64_MYSQL_VERSION"
  MYSQL_URL="$LINUX_X64_MYSQL_URL"
  MYSQL_BYTES="$LINUX_X64_MYSQL_SIZE_BYTES"
  MYSQL_SHA256="$LINUX_X64_MYSQL_SHA256"
  TAR_EXTRACT_FLAGS="-xJf"
  TAR_LIST_FLAGS="-tJf"
else
  echo "[DB Studio] Nền tảng $OS_NAME $ARCH_NAME chưa được hỗ trợ thiết lập tự động." >&2
  exit 1
fi

resolve_user_data_home() {
  if [[ -n "${DBSTUDIO_DATA_HOME:-}" ]]; then
    printf '%s' "${DBSTUDIO_DATA_HOME}"
    return
  fi
  local preview_suffix=""
  if [[ "$OS_NAME" == "Darwin" ]]; then
    if [[ "${DBSTUDIO_PREVIEW:-0}" == "1" ]]; then
      printf '%s/Library/Application Support/DB Studio Preview' "$HOME"
    else
      printf '%s/Library/Application Support/DB Studio' "$HOME"
    fi
  else
    local xdg="${XDG_DATA_HOME:-$HOME/.local/share}"
    if [[ "${DBSTUDIO_PREVIEW:-0}" == "1" ]]; then
      printf '%s/db-studio-preview' "$xdg"
    else
      printf '%s/db-studio' "$xdg"
    fi
  fi
}

USER_DATA_HOME="$(resolve_user_data_home)"
MANAGED_NODE_DIR="$USER_DATA_HOME/runtime/node"
MANAGED_MYSQL_DIR="$USER_DATA_HOME/runtime/mysql"
RECEIPT_PATH="$USER_DATA_HOME/runtime/setup-verified.json"
SETUP_TEMP_ROOT="$USER_DATA_HOME/tmp-setup"

json_field() {
  local file="$1"
  local key="$2"
  if [[ ! -f "$file" ]]; then
    return 1
  fi
  sed -n "s/^[[:space:]]*\"${key}\"[[:space:]]*:[[:space:]]*\"\(.*\)\"[[:space:]]*,*[[:space:]]*$/\1/p" "$file" | head -n 1
}

json_int_field() {
  local file="$1"
  local key="$2"
  if [[ ! -f "$file" ]]; then
    return 1
  fi
  sed -n "s/^[[:space:]]*\"${key}\"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\)[[:space:]]*,*[[:space:]]*$/\1/p" "$file" | head -n 1
}

file_mtime_epoch() {
  local file="$1"
  if [[ "$OS_NAME" == "Darwin" ]]; then
    stat -f %m "$file" 2>/dev/null || echo 0
  else
    stat -c %Y "$file" 2>/dev/null || echo 0
  fi
}

with_setup_guard_sh() {
  local action="$1"
  local guard_dir="$SETUP_TEMP_ROOT/setup.lock.json.guard.d"
  local owner_file="$guard_dir/owner.json"
  local deadline=$(( $(date +%s) + 8 ))
  while ! mkdir "$guard_dir" 2>/dev/null; do
    local mtime now owner_pid
    mtime="$(file_mtime_epoch "$guard_dir")"
    now="$(date +%s)"
    if (( now - mtime > 15 )); then
      owner_pid="$(json_int_field "$owner_file" "pid" || true)"
      if [[ -z "$owner_pid" ]] || ! kill -0 "$owner_pid" 2>/dev/null; then
        rm -rf "$guard_dir"
        continue
      fi
    fi
    if (( $(date +%s) >= deadline )); then
      echo "[DB Studio] Không thể giành khóa thiết lập tại \"$USER_DATA_HOME\" (timeout)." >&2
      return 1
    fi
    sleep 0.05
  done
  printf '{"pid": %s, "at": %s}\n' "$$" "$(date +%s)" > "$owner_file" 2>/dev/null || true
  local rc=0
  "$action" || rc=$?
  rm -rf "$guard_dir"
  return "$rc"
}

sha256_file() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    echo "[DB Studio] Không tìm thấy công cụ shasum hoặc sha256sum để xác minh chữ ký." >&2
    return 1
  fi
}

probe_node_bin() {
  local cand="$1"
  [[ -x "$cand" ]] || return 1
  local out
  out="$("$cand" -e 'process.stdout.write(process.versions.node + "|" + process.arch)' 2>/dev/null || true)"
  [[ -n "$out" ]] || return 1
  local ver="${out%%|*}"
  local arch="${out#*|}"
  local major="${ver%%.*}"
  if [[ "$major" =~ ^[0-9]+$ ]] && (( major >= NODE_MIN_MAJOR && major < NODE_MAX_MAJOR_EXCLUSIVE )) && [[ "$arch" == "$REQ_NODE_ARCH" ]]; then
    printf '%s' "$ver"
    return 0
  fi
  return 1
}

find_node_runtime() {
  if [[ -n "${DBSTUDIO_NODE_BIN:-}" ]]; then
    if ver="$(probe_node_bin "$DBSTUDIO_NODE_BIN")"; then
      FOUND_NODE_BIN="$DBSTUDIO_NODE_BIN"
      FOUND_NODE_SOURCE="override"
      FOUND_NODE_VERSION="$ver"
      return 0
    fi
  fi
  local managed_ptr
  managed_ptr="$(json_field "$MANAGED_NODE_DIR/current.json" "binaryPath" || true)"
  if [[ -n "$managed_ptr" ]]; then
    if ver="$(probe_node_bin "$managed_ptr")"; then
      FOUND_NODE_BIN="$managed_ptr"
      FOUND_NODE_SOURCE="managed"
      FOUND_NODE_VERSION="$ver"
      return 0
    fi
  fi
  if [[ "${DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY:-0}" != "1" ]]; then
    local cand
    if command -v node >/dev/null 2>&1; then
      cand="$(command -v node)"
      if ver="$(probe_node_bin "$cand")"; then
        FOUND_NODE_BIN="$cand"
        FOUND_NODE_SOURCE="system"
        FOUND_NODE_VERSION="$ver"
        return 0
      fi
    fi
    for cand in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
      if ver="$(probe_node_bin "$cand")"; then
        FOUND_NODE_BIN="$cand"
        FOUND_NODE_SOURCE="system"
        FOUND_NODE_VERSION="$ver"
        return 0
      fi
    done
  fi
  return 1
}

probe_mysql_bin() {
  local base="$1"
  local bin_path="$2"
  [[ -x "$bin_path" ]] || return 1
  local out
  out="$("$bin_path" --no-defaults --version 2>/dev/null || true)"
  [[ "$out" == *"8.4."* && "$out" != *"MariaDB"* && "$out" != *"mariadb"* ]] || return 1
  if [[ "$TARGET" == "macos-arm64" && "$out" != *"arm64"* ]]; then
    return 1
  fi
  if [[ "$TARGET" == "linux-x64" && "$out" != *"x86_64"* && "$out" != *"x64"* ]]; then
    return 1
  fi
  printf '%s' "$out"
  return 0
}

find_mysql_runtime() {
  if [[ -n "${MYSQL_BASEDIR:-}" ]]; then
    for cand_bin in "$MYSQL_BASEDIR/bin/mysqld" "$MYSQL_BASEDIR/sbin/mysqld"; do
      if out="$(probe_mysql_bin "$MYSQL_BASEDIR" "$cand_bin")"; then
        FOUND_MYSQL_BASEDIR="$MYSQL_BASEDIR"
        FOUND_MYSQL_BIN="$cand_bin"
        FOUND_MYSQL_SOURCE="override"
        return 0
      fi
    done
  fi
  local managed_base managed_bin
  managed_base="$(json_field "$MANAGED_MYSQL_DIR/current.json" "basedir" || true)"
  managed_bin="$(json_field "$MANAGED_MYSQL_DIR/current.json" "binaryPath" || true)"
  if [[ -n "$managed_base" && -n "$managed_bin" ]]; then
    if out="$(probe_mysql_bin "$managed_base" "$managed_bin")"; then
      FOUND_MYSQL_BASEDIR="$managed_base"
      FOUND_MYSQL_BIN="$managed_bin"
      FOUND_MYSQL_SOURCE="managed"
      return 0
    fi
  fi
  if [[ "${DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY:-0}" != "1" && "${DBSTUDIO_DISABLE_SYSTEM_MYSQL_DISCOVERY:-0}" != "1" ]]; then
    if out="$(probe_mysql_bin "/usr/local/mysql" "/usr/local/mysql/bin/mysqld")"; then
      FOUND_MYSQL_BASEDIR="/usr/local/mysql"
      FOUND_MYSQL_BIN="/usr/local/mysql/bin/mysqld"
      FOUND_MYSQL_SOURCE="system"
      return 0
    fi
    if [[ "$OS_NAME" == "Linux" ]]; then
      if out="$(probe_mysql_bin "/usr" "/usr/sbin/mysqld")"; then
        FOUND_MYSQL_BASEDIR="/usr"
        FOUND_MYSQL_BIN="/usr/sbin/mysqld"
        FOUND_MYSQL_SOURCE="system"
        return 0
      fi
      if out="$(probe_mysql_bin "/usr" "/usr/bin/mysqld")"; then
        FOUND_MYSQL_BASEDIR="/usr"
        FOUND_MYSQL_BIN="/usr/bin/mysqld"
        FOUND_MYSQL_SOURCE="system"
        return 0
      fi
    fi
  fi
  return 1
}

has_existing_mysql_datadir() {
  local d
  shopt -s nullglob
  for d in "$USER_DATA_HOME"/mysql-p*; do
    if [[ -f "$d/instance.json" ]]; then
      shopt -u nullglob
      return 0
    fi
  done
  shopt -u nullglob
  return 1
}

FOUND_NODE_BIN=""
FOUND_NODE_SOURCE=""
FOUND_NODE_VERSION=""
FOUND_MYSQL_BASEDIR=""
FOUND_MYSQL_BIN=""
FOUND_MYSQL_SOURCE=""
BOOTSTRAP_CONFIRMED=0

NODE_OK=0
MYSQL_OK=0
if find_node_runtime; then NODE_OK=1; fi
if find_mysql_runtime; then MYSQL_OK=1; fi

# Fast 100% offline path when compatible Node 24 LTS & MySQL 8.4 are already ready
if [[ "$NODE_OK" == "1" && "$MYSQL_OK" == "1" && "${DBSTUDIO_FORCE_SETUP:-0}" != "1" ]]; then
  export DBSTUDIO_NODE_BIN="$FOUND_NODE_BIN"
  export DBSTUDIO_NODE_SOURCE="$FOUND_NODE_SOURCE"
  export MYSQL_BASEDIR="$FOUND_MYSQL_BASEDIR"
  export DBSTUDIO_MYSQL_SOURCE="$FOUND_MYSQL_SOURCE"
  return 0 2>/dev/null || exit 0
fi

# Zero-Node Bootstrap when Node.js 24 LTS is missing or incompatible
if [[ "$NODE_OK" != "1" ]]; then
  echo ""
  echo "=== DB Studio v1.0.0 — Thiết lập lần đầu (Zero-Node Bootstrap) ==="
  echo "[Bước 1] Hệ điều hành: $OS_NAME ($ARCH_NAME) · Thư mục hồ sơ: $USER_DATA_HOME"
  echo "[Bước 2] Chưa có Node.js $NODE_MIN_MAJOR LTS ($REQ_NODE_ARCH) trên PATH/runtime riêng."
  if [[ "$MYSQL_OK" != "1" ]]; then
    echo "         Chưa có MySQL Server 8.4 — trình thiết lập sẽ tiếp tục hỗ trợ sau khi có Node.js."
  else
    echo "         Đã phát hiện MySQL 8.4 tương thích tại $FOUND_MYSQL_BASEDIR ($FOUND_MYSQL_SOURCE)."
  fi
  echo "[Bước 3] Thành phần cần tải từ nguồn chính thức:"
  echo "         - Node.js v$NODE_VER (MIT) · ~$((NODE_BYTES / 1048576)) MB"
  echo "           Nguồn  : $NODE_URL"
  echo "           SHA-256: $NODE_SHA256"
  if [[ "$MYSQL_OK" != "1" ]]; then
    echo "         - MySQL Community Server v$MYSQL_VER (GPLv2) · ~$((MYSQL_BYTES / 1048576)) MB"
    echo "           Nguồn  : $MYSQL_URL"
    echo "           SHA-256: $MYSQL_SHA256"
  fi
  echo "         Thư mục cài: $USER_DATA_HOME/runtime (KHÔNG cần sudo, KHÔNG sửa hệ thống)"

  if [[ "${DBSTUDIO_SETUP_ACCEPT:-}" == "0" ]]; then
    echo "[Bước 4] Người dùng đã hủy thiết lập (DBSTUDIO_SETUP_ACCEPT=0)." >&2
    exit 1
  elif [[ "${DBSTUDIO_SETUP_ACCEPT:-}" == "1" ]]; then
    BOOTSTRAP_CONFIRMED=1
  else
    if [[ ! -t 0 ]]; then
      echo "[Bước 4] Thiếu Node.js 24 trong môi trường non-interactive. Đặt DBSTUDIO_SETUP_ACCEPT=1 để cho phép tải Node.js v$NODE_VER chính thức." >&2
      exit 1
    fi
    read -r -p $'\n[Bước 4] Bạn đồng ý tải và thiết lập DB Studio ngay? [Y/n]: ' reply
    reply_lc="$(printf '%s' "$reply" | tr '[:upper:]' '[:lower:]')"
    if [[ -n "$reply_lc" && "$reply_lc" != "y" && "$reply_lc" != "yes" && "$reply_lc" != "c" && "$reply_lc" != "co" ]]; then
      echo "[DB Studio] Đã hủy thiết lập. Không có dữ liệu hoặc tệp hệ thống nào bị thay đổi."
      exit 1
    fi
    BOOTSTRAP_CONFIRMED=1
  fi

  SESSIONS_ROOT="$SETUP_TEMP_ROOT/sessions"
  mkdir -p -m 700 "$USER_DATA_HOME" "$MANAGED_NODE_DIR" "$SETUP_TEMP_ROOT" "$SESSIONS_ROOT"
  SESSION_ID="node-boot-$$-$(date +%s)-$RANDOM"
  LOCK_ID="sh-${SESSION_ID}"
  SESSION_DIR="$SESSIONS_ROOT/$SESSION_ID"
  STAGING_DIR="$MANAGED_NODE_DIR/.staging-$NODE_VER-$$-$RANDOM"
  LOCK_FILE="$SETUP_TEMP_ROOT/setup.lock.json"
  LOCK_ACQUIRED=0

  acquire_node_setup_lock() {
    if [[ -L "$LOCK_FILE" ]] || { [[ -e "$LOCK_FILE" ]] && [[ ! -f "$LOCK_FILE" ]]; }; then
      echo "[DB Studio] Tệp khóa thiết lập tại \"$LOCK_FILE\" không hợp lệ (từ chối ghi đè)." >&2
      return 1
    fi
    if [[ -f "$LOCK_FILE" ]]; then
      local existing_pid existing_mtime now existing_session
      existing_pid="$(json_int_field "$LOCK_FILE" "pid" || true)"
      if [[ -z "$existing_pid" ]]; then
        existing_mtime="$(file_mtime_epoch "$LOCK_FILE")"
        now="$(date +%s)"
        if (( now - existing_mtime < 10 )); then
          echo "[DB Studio] Một tiến trình thiết lập khác đang khởi tạo khóa cài đặt. Vui lòng chờ giây lát rồi thử lại." >&2
          return 1
        fi
      elif kill -0 "$existing_pid" 2>/dev/null; then
        echo "[DB Studio] Tiến trình setup khác (PID $existing_pid) đang cài đặt runtime tại \"$USER_DATA_HOME\"." >&2
        return 1
      else
        existing_session="$(json_field "$LOCK_FILE" "sessionDir" || true)"
        if [[ -n "$existing_session" && "$existing_session" == "$SESSIONS_ROOT/"* && "$existing_session" != *".."* ]]; then
          rm -rf "$existing_session"
        fi
      fi
      local stale_backup="$SETUP_TEMP_ROOT/setup.lock.json.stale.$$.$RANDOM"
      mv -f "$LOCK_FILE" "$stale_backup" 2>/dev/null || true
      rm -f "$stale_backup"
    fi

    mkdir -p -m 700 "$SESSION_DIR" "$STAGING_DIR"
    local lock_tmp="$SETUP_TEMP_ROOT/setup.lock.json.tmp.$$.$RANDOM"
    local started_ms="$(( $(date +%s) * 1000 ))"
    cat > "$lock_tmp" <<EOF
{
  "schemaVersion": 1,
  "lockId": "$LOCK_ID",
  "pid": $$,
  "component": "node",
  "sessionId": "$SESSION_ID",
  "sessionDir": "$SESSION_DIR",
  "startedAt": $started_ms
}
EOF
    chmod 600 "$lock_tmp"
    if ! ln "$lock_tmp" "$LOCK_FILE" 2>/dev/null; then
      rm -f "$lock_tmp"
      echo "[DB Studio] Một tiến trình thiết lập khác đã chiếm khóa cài đặt tại \"$USER_DATA_HOME\"." >&2
      return 1
    fi
    rm -f "$lock_tmp"
    LOCK_ACQUIRED=1
    return 0
  }

  release_node_setup_lock() {
    if [[ "$LOCK_ACQUIRED" == "1" && -f "$LOCK_FILE" ]]; then
      local cur_id cur_pid
      cur_id="$(json_field "$LOCK_FILE" "lockId" || true)"
      cur_pid="$(json_int_field "$LOCK_FILE" "pid" || true)"
      if [[ "$cur_id" == "$LOCK_ID" && "$cur_pid" == "$$" ]]; then
        rm -f "$LOCK_FILE"
      fi
    fi
    return 0
  }

  cleanup_node_bootstrap() {
    if [[ "$LOCK_ACQUIRED" == "1" ]]; then
      with_setup_guard_sh release_node_setup_lock >/dev/null 2>&1 || true
      LOCK_ACQUIRED=0
    fi
    rm -rf "$SESSION_DIR" "$STAGING_DIR"
    rmdir "$SESSIONS_ROOT" 2>/dev/null || true
  }

  with_setup_guard_sh acquire_node_setup_lock
  trap cleanup_node_bootstrap EXIT INT TERM

  PART_ARCHIVE="$SESSION_DIR/$NODE_FILE.part"
  echo "[Bước 5a] Đang tải Node.js v$NODE_VER chính thức..."
  if ! curl -fL --retry 2 --connect-timeout 20 -C - -o "$PART_ARCHIVE" "$NODE_URL"; then
    echo "[DB Studio] Lỗi tải Node.js từ $NODE_URL. Kiểm tra kết nối internet rồi thử lại." >&2
    rm -f "$PART_ARCHIVE"
    exit 1
  fi

  GOT_BYTES="$(wc -c < "$PART_ARCHIVE" | tr -d '[:space:]')"
  if [[ "$GOT_BYTES" != "$NODE_BYTES" ]]; then
    echo "[DB Studio] Kích thước file Node.js tải về không đầy đủ ($GOT_BYTES != $NODE_BYTES bytes). Đã xóa file tạm." >&2
    rm -f "$PART_ARCHIVE"
    exit 1
  fi

  GOT_SHA256="$(sha256_file "$PART_ARCHIVE" | tr '[:upper:]' '[:lower:]')"
  EXP_SHA256="$(printf '%s' "$NODE_SHA256" | tr '[:upper:]' '[:lower:]')"
  if [[ "$GOT_SHA256" != "$EXP_SHA256" ]]; then
    echo "[DB Studio] SHA-256 Node.js không khớp manifest chính thức ($GOT_SHA256 != $EXP_SHA256). Đã hủy giải nén." >&2
    rm -f "$PART_ARCHIVE"
    exit 1
  fi

  if ! archive_entries="$(tar "$TAR_LIST_FLAGS" "$PART_ARCHIVE" 2>/dev/null)"; then
    echo "[DB Studio] Không đọc được cấu trúc archive $NODE_FILE. Đã hủy giải nén." >&2
    rm -f "$PART_ARCHIVE"
    exit 1
  fi
  if printf '%s\n' "$archive_entries" | grep -Eq '^/|(^|/)\.\.(/|$)'; then
    echo "[DB Studio] Archive $NODE_FILE chứa đường dẫn không an toàn. Đã hủy giải nén." >&2
    rm -f "$PART_ARCHIVE"
    exit 1
  fi

  echo "[Bước 5b] Xác minh SHA-256 khớp. Đang giải nén vào runtime riêng..."
  if [[ "$OS_NAME" == "Linux" ]]; then
    tar "$TAR_EXTRACT_FLAGS" "$PART_ARCHIVE" -C "$STAGING_DIR" --strip-components=1 --no-same-owner
  else
    tar "$TAR_EXTRACT_FLAGS" "$PART_ARCHIVE" -C "$STAGING_DIR" --strip-components=1
  fi

  STAGED_NODE_BIN="$STAGING_DIR/bin/node"
  if ! ver="$(probe_node_bin "$STAGED_NODE_BIN")"; then
    echo "[DB Studio] Binary Node.js sau giải nén không hoạt động trên $OS_NAME $ARCH_NAME." >&2
    exit 1
  fi

  DEST_NODE_DIR="$MANAGED_NODE_DIR/$NODE_VER"
  if [[ -d "$DEST_NODE_DIR" ]]; then
    DEST_NODE_DIR="$MANAGED_NODE_DIR/$NODE_VER-$$"
  fi
  mv "$STAGING_DIR" "$DEST_NODE_DIR"
  FOUND_NODE_BIN="$DEST_NODE_DIR/bin/node"
  FOUND_NODE_SOURCE="managed"
  FOUND_NODE_VERSION="$ver"

  PTR_TMP="$MANAGED_NODE_DIR/current.json.tmp.$$"
  cat > "$PTR_TMP" <<EOF
{
  "schemaVersion": 1,
  "component": "node",
  "version": "$NODE_VER",
  "basedir": "$DEST_NODE_DIR",
  "binaryPath": "$FOUND_NODE_BIN",
  "sha256": "$GOT_SHA256",
  "installedAt": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
}
EOF
  chmod 600 "$PTR_TMP"
  mv "$PTR_TMP" "$MANAGED_NODE_DIR/current.json"
  trap - EXIT INT TERM
  cleanup_node_bootstrap
  echo "[Bước 5b] Đã thiết lập Node.js v$ver tại $DEST_NODE_DIR"
fi

# Run 9-step setup wizard when MySQL is missing/incompatible or Node was just bootstrapped on clean machine
if [[ "$MYSQL_OK" != "1" || "$BOOTSTRAP_CONFIRMED" == "1" || "${DBSTUDIO_FORCE_SETUP:-0}" == "1" ]]; then
  WIZARD_ARGS=("$APP_DIR/scripts/setup-wizard.mjs" "--skip-launch")
  if [[ "$BOOTSTRAP_CONFIRMED" == "1" ]]; then
    WIZARD_ARGS+=("--already-confirmed")
  fi
  if [[ "${DBSTUDIO_SETUP_ACCEPT:-}" == "1" ]]; then
    WIZARD_ARGS+=("--yes")
  fi
  if [[ "${DBSTUDIO_NO_BROWSER:-0}" == "1" ]] || [[ ! -t 0 ]]; then
    WIZARD_ARGS+=("--cli")
  fi
  "$FOUND_NODE_BIN" "${WIZARD_ARGS[@]}"
  find_mysql_runtime
fi

if [[ -z "$FOUND_MYSQL_BASEDIR" ]]; then
  echo "[DB Studio] Chưa có MySQL Server 8.4 sẵn sàng." >&2
  exit 1
fi

export DBSTUDIO_NODE_BIN="$FOUND_NODE_BIN"
export DBSTUDIO_NODE_SOURCE="$FOUND_NODE_SOURCE"
export MYSQL_BASEDIR="$FOUND_MYSQL_BASEDIR"
export DBSTUDIO_MYSQL_SOURCE="$FOUND_MYSQL_SOURCE"
