# Hướng dẫn thiết lập lần đầu, nâng cấp & vận hành DB Studio v1.0.0

Tài liệu này dành cho gói phát hành **DB Studio v1.0.0** (giai đoạn chuẩn bị phát hành **Final Release Gate & Cross-Platform Qualification** trên `macos-arm64`, `windows-x64`, `linux-x64`). Trạng thái nghiệm thu thực tế từng nền tảng được công bố trung thực tại [RELEASE-NOTES-v1.0.0.md](RELEASE-NOTES-v1.0.0.md).

---

## 1. Kiến trúc cài đặt One-Click & Yêu cầu kết nối lần đầu

> **Công bố minh bạch về dung lượng & thành phần gói:** Gói nén DB Studio v1.0.0 (`~148–151 MB` SI / `~141–144 MiB` tùy hệ điều hành; dung lượng byte và mã SHA-256 chính xác công bố trong `SHA256SUMS.txt`) đóng gói sẵn ứng dụng web (`278` câu CK Lý thuyết, `91` câu GK2, `276` bài SQL Lab + `2` fixture, `14` visual SVG/PNG/PDF), SQL Runner, thư viện thực thi Node (`node_modules` sản xuất), `56` tài liệu PDF gốc trong `bundled-docs/` (`141,857,068` bytes) và trình thiết lập **Zero-Node One-Click Setup**. Gói phân phối **không** nhúng sẵn binary Node.js hay MySQL GPLv2 bên trong tệp nén.
>
> - **Khi máy đã có Node.js 24 LTS+ và MySQL Server 8.4:** Khởi chạy ngay không cần tải thêm (vẫn khởi tạo vùng sandbox DB Studio riêng và giữ nguyên MySQL hiện có).
> - **Khi máy chưa có Node.js 24 hoặc MySQL 8.4:** Cần kết nối **Internet một lần duy nhất** ở lần chạy đầu tiên để trình thiết lập (hoạt động ngay cả khi chưa cài Node.js) hiển thị rõ nguồn tải HTTPS chính thức đã khóa allowlist (`nodejs.org`, `downloads.mysql.com`, `dev.mysql.com`), tổng dung lượng tải khi thiếu cả hai thành phần (**macOS ARM64:** `~221 MB` / `211 MiB` gồm Node `53.2 MB` + MySQL `168.0 MB`; **Windows x64:** `~319 MB` / `304 MiB` gồm Node `37.8 MB` + MySQL `281.2 MB`; **Linux x64:** `~112 MB` / `107 MiB` gồm Node `32.3 MB` + MySQL `79.8 MB`), xác minh bắt buộc mã **SHA-256** theo manifest (không bao giờ chỉ dựa vào MD5), hỗ trợ tự động thử lại/nối tiếp khi rớt mạng & chuyển sang `fallbackUrl` chính thức cùng checksum, và cài đặt hoàn toàn trong thư mục người dùng sau khi bạn xác nhận.
> - **Hoạt động ngoại tuyến 100% sau khi thiết lập xong:** Từ lần mở thứ hai trở đi, DB Studio khởi động trực tiếp ngoại tuyến mà không kiểm tra update, không tải lại runtime và không cần Internet để làm bài SQL, chấm bài tự động, thi thử hay mở 56 tài liệu gốc.

| Nền tảng | Launcher | Thư mục hồ sơ chuẩn (`USER_DATA_HOME`) | Trạng thái nghiệm thu |
| :--- | :--- | :--- | :--- |
| **macOS ARM64** | `START-DB-STUDIO.command` | `~/Library/Application Support/DB Studio` | **VERIFIED (Runtime & Clean-Machine)** |
| **Windows x64** | `START-DB-STUDIO.cmd` | `%LOCALAPPDATA%\DB Studio` | **PACKAGED & STATIC-VERIFIED — RUNTIME PENDING CI/TARGET-HOST** |
| **Linux x64** (Ubuntu 24.04 LTS) | `START-DB-STUDIO.sh` | `$XDG_DATA_HOME/db-studio` hoặc `~/.local/share/db-studio` | **PACKAGED & STATIC-VERIFIED — RUNTIME PENDING CI/TARGET-HOST** |

*(Không tuyên bố hỗ trợ macOS Intel, Windows ARM hoặc các bản phân phối Linux chưa kiểm thử.)*

---

## 2. Hướng dẫn thiết lập lần đầu & Khởi chạy hằng ngày

### 2.1. Quy trình One-Click (9 bước tự động có xác nhận)
1. Giải nén gói RC vào thư mục cố định (không chạy trực tiếp bên trong tệp ZIP). Hỗ trợ đường dẫn có khoảng trắng và tên tiếng Việt Unicode.
2. Mở launcher của hệ điều hành (`./START-DB-STUDIO.command`, `START-DB-STUDIO.cmd`, hoặc `./START-DB-STUDIO.sh`) bằng tài khoản người dùng **bình thường** (không dùng `sudo` hoặc Administrator).
3. Nếu thiếu Node.js 24 LTS hoặc MySQL 8.4:
   - Launcher kiểm tra hệ điều hành, CPU architecture, dung lượng trống, cổng khả dụng và MySQL sẵn có (Bước 1–2).
   - Hiển thị thành phần cần tải, URL chính thức từ `nodejs.org`/`downloads.mysql.com`, dung lượng, mã SHA-256 và cam kết không đụng tới hệ thống (Bước 3).
   - Yêu cầu bạn xác nhận trước khi tải (Bước 4).
   - Tải qua HTTPS allowlist và xác minh toàn vẹn **SHA-256** bắt buộc (cộng kiểm tra phụ MD5 Oracle khi có) trước khi giải nén an toàn vào `<USER_DATA_HOME>/runtime/` (Bước 5).
   - Khởi tạo vùng dữ liệu MySQL riêng `<USER_DATA_HOME>/mysql-p<cổng>/` với 24 sandbox tối thiểu quyền (không hỏi mật khẩu root máy cá nhân), chạy SQL Runner và thực hiện kiểm thử thật `SELECT 1` + chấm mẫu `lab-ege-a1` (Bước 6–8).
   - Lưu chứng nhận `runtime/setup-verified.json` và mở ứng dụng tại `http://127.0.0.1:4273/#/` (Bước 9).
4. **Trên Ubuntu 24.04 LTS x64 tối giản:** Cài sẵn các gói hệ thống bắt buộc gồm `libaio1t64`, `libnuma1`, `curl`, `xz-utils` (`sudo apt-get update && sudo apt-get install -y libaio1t64 libnuma1 curl xz-utils`). Khi dùng MySQL `8.4.11` tự tải trong hồ sơ người dùng (`<USER_DATA_HOME>/runtime/mysql/`), DB Studio tự kiểm tra `ldd`, xác minh ABI ELF64 x86-64 và chủ sở hữu gói `libaio1t64` rồi tạo symlink tương thích cục bộ `<mysqlDir>/lib/private/libaio.so.1 -> libaio.so.1t64` (không dùng `sudo`, không sửa `/usr/lib` hay `/lib`).
5. Nhấn **Ctrl+C** trong cửa sổ terminal launcher để dừng sạch toàn bộ dịch vụ.

---

## 3. Khắc phục sự cố (Troubleshooting)

DB Studio phân loại rõ các nhóm chẩn đoán thay vì báo chung `"Backend offline"` (hiển thị cả trong Terminal lẫn **Cài đặt → Chẩn đoán hệ thống thực tế**):

1. **`MISSING_DEPENDENCY` (Thiếu thành phần / Sai phiên bản / Thiếu thư viện Linux):** Chạy lại launcher để thiết lập phần thiếu, hoặc kiểm tra `MYSQL_BASEDIR` trỏ đúng thư mục MySQL 8.4.
2. **Mất mạng, cắt kết nối giữa chừng hoặc checksum/archive không khớp (`ERR_CHECKSUM_MISMATCH` / `ERR_INCOMPLETE_DOWNLOAD` / `ERR_NETWORK_DOWNLOAD`):** Tệp tạm được cô lập riêng trong `<USER_DATA_HOME>/tmp-setup/sessions/<sessionId>/` và tự dọn đúng phiên đó mà không chạm tới `runtime/` hay dữ liệu người dùng; khi có mạng lại chỉ cần mở lại launcher để tải lại hoặc nối tiếp an toàn.
3. **`SETUP_IN_PROGRESS` (`tmp-setup/setup.lock.json`):** Một cửa sổ launcher khác đang tải/cài runtime cho cùng hồ sơ (`SetupLock` nguyên tử). Hãy chờ tiến trình đang mở hoàn tất; nếu tiến trình trước bị tắt đột ngột, DB Studio tự phát hiện lock hết hiệu lực ở lần chạy tiếp theo.
4. **`PROFILE_LOCK_CONFLICT` (Hồ sơ đang được dùng):** Đã có một cửa sổ DB Studio khác đang mở. Đóng bản đang mở bằng Ctrl+C hoặc chạy song song bản xem thử tách biệt hồ sơ (`DBSTUDIO_PREVIEW=1`).
5. **`PORT_CONFLICT` (Xung đột cổng 4273 / 3173):** Đổi cổng nhanh bằng biến môi trường `DBSTUDIO_WEB_PORT=4280 DBSTUDIO_RUNNER_PORT=3180` (hoặc trên Windows: `set DBSTUDIO_WEB_PORT=4280 && set DBSTUDIO_RUNNER_PORT=3180 && START-DB-STUDIO.cmd`).
6. **Máy đã có MySQL trên cổng 3306 / MySQL Workbench:** DB Studio giữ nguyên dịch vụ trên `3306` và chỉ lắng nghe trên `127.0.0.1:33074–33089`.
7. **`MYSQL_NOT_READY` / `SANDBOX_INIT_FAILED`:** Mở tệp log được in ra tại `<USER_DATA_HOME>/mysql-p<cổng>/mysqld.err.log`. Không xóa thư mục `progress/`.
8. **`RUNNER_NOT_READY` / `RUNNER_IDENTITY_MISMATCH`:** Dùng nút **Kết nối lại Runner** ngay trong SQL Lab / Thi thử SQL (bài nháp được giữ nguyên), hoặc tải lại trang khi đang chạy từ cùng launcher.

---

## 4. Nâng cấp an toàn, Cách ly thư mục & Bảo toàn dữ liệu

### 4.1. Phân tách triệt để Ứng dụng · Runtime · Dữ liệu người dùng
- **Thư mục ứng dụng (có thể thay thế khi nâng cấp):** `web/`, `bundled-docs/`, `server/`, `shared/`, `data/`, `scripts/`, `START-DB-STUDIO.*`.
- **Thư mục dữ liệu độc lập (`<USER_DATA_HOME>`):**
  - `<USER_DATA_HOME>/runtime/` — Node 24 (`node/<ver>/current.json`) & MySQL 8.4 (`mysql/<ver>/current.json`, lưu `previousVersion`) + `setup-verified.json`.
  - `<USER_DATA_HOME>/tmp-setup/setup.lock.json` — Khóa thiết lập nguyên tử đa tiến trình (`SetupLock`, không phá vỡ setup đang chạy khi mở launcher thứ hai).
  - `<USER_DATA_HOME>/tmp-setup/sessions/<sessionId>/` — Tệp tải tạm cô lập theo từng phiên setup (chỉ tự xóa đúng phiên thuộc quyền sở hữu khi hoàn tất hoặc lỗi).
  - `<USER_DATA_HOME>/mysql-p<cổng>/` — Dữ liệu sandbox cô lập + `instance.json` (lưu `mysqlVersion`).
  - `<USER_DATA_HOME>/progress/` — `user-progress.json` đồng bộ kiểm soát `X-DBStudio-Expected-Revision` + tối đa `5` bản sao lưu xoay vòng + `upgrade-backups/`.
  - `<USER_DATA_HOME>/personal-docs/blobs/` — Tệp PDF cá nhân lưu theo SHA-256 trên đĩa.
  - `<USER_DATA_HOME>/profile.lock.json` — Khóa single-writer nguyên tử bảo vệ toàn vẹn hồ sơ (được cả trình setup lẫn launcher tôn trọng).

### 4.2. Quy trình nâng cấp phiên bản mới
1. Đóng DB Studio bản cũ bằng **Ctrl+C**.
2. Giải nén phiên bản DB Studio mới vào một thư mục mới.
3. Chạy launcher ở thư mục mới — runtime tương thích trong `<USER_DATA_HOME>/runtime/` được **tái sử dụng ngay** không cần tải lại; toàn bộ tiến trình học tập, Sổ tay lỗi sai, lịch sử thi (`GK2`, `CK Lab`, `CK Lý thuyết`), ghi chú và tài liệu cá nhân được bảo toàn nguyên vẹn.
4. **Chế độ xem thử song song (`DBSTUDIO_PREVIEW=1`):** Dùng `DBSTUDIO_PREVIEW=1` (cộng thêm cổng khác) khi muốn thử nghiệm hoàn toàn tách biệt với hồ sơ thật (`DB Studio Preview`).
5. **Chống hạ cấp MySQL không an toàn:** Hệ thống từ chối fail-closed nếu khởi chạy một binary MySQL cũ hơn `mysqlVersion` ghi trong `instance.json`, bảo vệ nguyên vẹn `datadir`. Nếu cần chuyển dữ liệu sang bản ứng dụng cũ hơn, hãy xuất sao lưu JSON từ **Cài đặt** trước.

### 4.3. Sao lưu & Khôi phục thủ công (Backup & Restore JSON)
- Mở **Cài đặt → Sao lưu & Dữ liệu cá nhân** và chọn **Xuất sao lưu JSON** để lưu một tệp snapshot toàn bộ tiến độ, lịch sử thi (`GK2`, `CK Lab`, `CK Lý thuyết`), Sổ tay lỗi sai và ghi chú trước khi đổi máy hoặc cài lại hệ điều hành.
- Khi cần khôi phục sang máy mới hoặc sau khi dọn hồ sơ, chọn **Nhập sao lưu JSON** tại **Cài đặt** (bộ kiểm soát xung đột `X-DBStudio-Expected-Revision` và kiểm tra tương thích schema sẽ từ chối an toàn các tệp hỏng hoặc schema tương lai).

---

## 5. Hướng dẫn gỡ cài đặt an toàn (Bảo toàn tiến độ học tập)

1. Đóng DB Studio đang chạy bằng **Ctrl+C**.
2. **Xóa thư mục ứng dụng đã giải nén** (ví dụ thư mục chứa `START-DB-STUDIO.*`).
3. **(Tùy chọn) Xóa runtime đã tải:** Xóa riêng thư mục `<USER_DATA_HOME>/runtime/`, `<USER_DATA_HOME>/tmp-setup/` và `<USER_DATA_HOME>/mysql-p*/` nếu bạn muốn giải phóng dung lượng đĩa.
4. **Mặc định giữ nguyên `<USER_DATA_HOME>/progress/` và `<USER_DATA_HOME>/personal-docs/`** để toàn bộ tiến trình ôn thi, Sổ tay lỗi sai, bài làm đã lưu và tài liệu cá nhân vẫn còn nguyên nếu bạn cài lại hoặc nâng cấp sau này. Chỉ xóa toàn bộ `<USER_DATA_HOME>` khi bạn chủ động muốn xóa sạch dữ liệu học tập (khuyên **Xuất sao lưu JSON** ở **Cài đặt** trước).

---

## 6. Giấy phép mã nguồn mở & Bản quyền bên thứ ba
- **Mã nguồn DB Studio:** Xem tệp `THIRD-PARTY-NOTICES.txt` và thư mục `licenses/` trong gói phân phối (bản RC này chưa đính kèm tệp `LICENSE` gốc riêng cho phần mã DB Studio).
- **Runtime bên thứ ba tải riêng khi người dùng xác nhận:** **Node.js `v24.23.0`** (giấy phép **MIT** từ `nodejs.org`) và **MySQL Community Server `8.4.11`** (giấy phép **GPL-2.0-only** với **Universal FOSS Exception** từ `downloads.mysql.com` / `dev.mysql.com`) được tải trực tiếp từ nguồn chính thức vào máy người dùng chứ không nhúng kèm trong tệp nén phân phối. Danh mục đầy đủ giấy phép thư viện npm và runtime đi kèm nằm tại `THIRD-PARTY-NOTICES.txt` trong thư mục giải nén.

---

## 7. Checklist nghiệm thu runtime còn mở cho Windows x64 & Linux x64
Chạy workflow [`.github/workflows/release-matrix-ci.yml`](.github/workflows/release-matrix-ci.yml) (`build-and-verify` + `clean-machine-bootstrap`) trên runner `macos-15`, `windows-latest`, `ubuntu-24.04` (hoặc máy Windows 11 x64 / Ubuntu 24.04 LTS x64 thật):
1. Xác minh zero-Node bootstrap khi tước `node`/`mysql` khỏi `PATH` + `DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY=1` -> khởi chạy tới `verifyRuntimeEndpoints` + SQL thực tế + khởi động lại hoàn toàn offline.
2. Chạy `verify-unpacked-runtime.mjs` + Playwright Chromium smoke trên cả `3` hệ điều hành.
