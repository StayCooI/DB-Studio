# RELEASE.md — DB Studio GK2 Edition (Phase 5.0.2)

Trạng thái: **đã phát hành công khai v0.1.0** tại [GitHub Releases](https://github.com/StayCooI/DB-Studio/releases/tag/v0.1.0). Repo: [StayCooI/DB-Studio](https://github.com/StayCooI/DB-Studio).

## 1. Kiến trúc đóng gói
```text
DB-Studio-v0.1.0-<target>/
├── Start-DB-Studio.{bat|command|sh}   launcher theo OS (không root/admin)
├── runtime/node(.exe) + NODE_LICENSE.txt   Node.js v24.22.3 chính thức (SHA-256 pin)
├── app/launcher.mjs, data-service.mjs, serve-web.mjs, known-content-ids.json, release.json
├── dist/                              production frontend (Vite)
├── VERSION, README.md (VI), RELEASE_NOTES.md (VI), THIRD_PARTY_NOTICES.txt
```
- Backend bundle bằng `esbuild --bundle --packages=external` (chỉ dùng built-in Node + `node:sqlite`; không `node_modules` trong ZIP).
- Frontend + backend bundle dùng chung giữa các target; chỉ runtime Node và launcher khác nhau.
- Build tái lập: `npm run release:build` (`scripts/build-release.mjs`), tải runtime từ `nodejs.org/dist/v24.22.3/`, xác minh SHA-256 theo checksum chính thức, kiểm toán ZIP (`scripts/audit-release.mjs`).
- CI: `.github/workflows/release-build.yml` (matrix ubuntu/macos-14/windows, `workflow_dispatch` thủ công). Chưa chạy; runtime của Windows x64, macOS Intel x64 và Linux x64 vẫn ghi **UNVERIFIED** cho đến khi có kết quả CI/native smoke.

## 2. Launcher
Đường dẫn tương đối từ vị trí launcher; hỗ trợ dấu cách/tiếng Việt; từ chối chạy root/Administrator; kiểm tra cổng trước khi chạy (`3101`, `5173` cố định, không tự đổi, không kill tiến trình khác); phân biệt DB Studio đang chạy (nhận diện qua `/api/data/v1/health`) với ứng dụng khác; chờ health check thật; mở trình duyệt mặc định; dừng child process do chính nó tạo khi thoát/Ctrl+C. Biến `DBSTUDIO_NO_OPEN=1`, `DBSTUDIO_DATA_DIR`, `DBSTUDIO_DATA_PORT`, `DBSTUDIO_WEB_PORT` chỉ dùng cho kiểm thử.

## 3. Release profile GK2
`src/config/releaseProfile.ts` (`sqlLabEnabled=false`): ẩn SQL Lab khỏi navigation; route `#/sql` hiển thị thông báo phạm vi (không yêu cầu MySQL); mã nguồn SQL workspace và bản nháp SQL trong dữ liệu người dùng được giữ nguyên. Settings hiển thị `GK2 Edition · v0.1.0`.

## 4. Kiểm tra cập nhật
`GET /api/data/v1/updates/check` (Local Data Service, timeout 3.5s): GitHub Releases API công khai, SemVer, bỏ qua draft/prerelease, chọn asset theo OS/arch, fallback mở trang release, không lưu PAT, không tự tải/chạy. Nút thủ công + tùy chọn tự động tối đa 1 lần/ngày (mặc định tắt). Bản đóng gói mặc định kiểm tra `StayCooI/DB-Studio`; có thể ghi đè bằng `DBSTUDIO_UPDATE_REPO`. Repo private → `private_or_unauthorized`, không tích hợp credentials.

## 5. Bản vá an toàn lưu trữ (Mục 8)
- **A. Hai tab cùng IndexedDB**: lỗi được xác nhận — mỗi tab cấp `opSeq` từ cùng `lastOpSeq`, nên hai op khác nhau cùng `(opKey, opSeq)`; tab chậm có thể xóa pending op của tab kia. Sửa tối thiểu: mỗi op có `opId` (UUID) + `tabId`; xóa/chuyển conflict bằng so sánh `opId` + `opSeq` trong cùng Dexie transaction; `lastOpSeq` merge bằng `max` trong transaction; rebase không ghi đè op của tab khác. Test: `tests/phase5-0-2-release.test.ts` (8.A).
- **B. Replace import mất response**: thêm `importToken` + `expectedDatasetEpoch`; server lưu `last_replace_import_token/result` trong `app_meta` (xóa khi có ghi mới/reset), retry cùng token trả `alreadyCommitted` (không tạo backup thứ hai); client reconcile qua `bootstrap.lastReplaceImportToken` khi lỗi mạng (status 0), UI không báo thất bại sai. Test 8.B.
- **C. ProcessLock trong release**: kiểm thử thực trên tiến trình thật: port bị chiếm → service thoát, lock được giải phóng; lock hỏng → fail closed, không xóa; SIGKILL → lock cũ, lần chạy sau thu hồi an toàn; hai launcher đồng thời → đúng một data service. Không phát hiện lỗi mất dữ liệu; thêm thông báo `EADDRINUSE` tiếng Việt và giải phóng lock.

## 6. Mức xác minh theo nền tảng
| Target | BUILT | SMOKE TESTED | NATIVE VERIFIED |
|---|---|---|---|
| macos-arm64 | ✔ | ✔ | ✔ (máy phát triển, Node v24.22.3) |
| macos-x64 | ✔ | — | — (UNVERIFIED runtime) |
| windows-x64 | ✔ | — | — (UNVERIFIED runtime) |
| linux-x64 | ✔ | — | — (UNVERIFIED runtime) |

Chỉ kiểm tra cấu trúc ZIP, SHA-256 runtime, quyền thực thi và nội dung cho 3 target còn lại; chưa có bằng chứng chạy native. Không được ghi Windows/Linux/macOS-x64 là PASS cho tới khi CI hoặc máy thật xác nhận.

## 7. Giới hạn còn lại
- Chưa ký số (Authenticode / Apple Notarization); README hướng dẫn xác minh nguồn + SHA-256, không yêu cầu tắt SmartScreen/Gatekeeper.
- Launcher yêu cầu cửa sổ terminal luôn mở khi học (không có tray/GUI).
- `updateRepo` mặc định là `StayCooI/DB-Studio` cho các gói dựng từ trạng thái hiện tại.
- Nội dung đề thi đã số hóa (91 câu, 19 bài): **Product Owner phải xác nhận quyền phân phối** trước khi công khai (xem audit trong Review package).
