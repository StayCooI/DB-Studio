# DB Studio v0.2.0 — Final Lab Edition

> **Bản release candidate để Lead Reviewer và Product Owner kiểm tra.** Đây là công cụ ôn tập độc lập, không phải tài liệu chính thức của trường và không bảo đảm nội dung trùng với đề thi sắp tới.

DB Studio hỗ trợ ôn **GK2 Chương 4** và **SQL Lab cuối kỳ**. Bản này có 23 bộ đề/tập bài tập, 276 câu đã xác minh (267 câu có bộ test chấm SQL tự động — trong đó 4 câu kèm sơ đồ ER cần tự đánh giá phần sơ đồ khi thi thử — và 9 câu Self-Check), 38 bài học SQL, thi thử SQL, nhập/xuất `MSSV.sql`, cùng Quick Reference 7 trang và Handbook 25 trang.

## Bản RC và nền tảng

RC hiện đã đóng gói cho **macOS ARM64** và **Windows x64**. Bản **macOS ARM64** đã chạy thực tế trên máy phát triển với Node.js 24.22.3 và MySQL Community Server 8.4.11. Bản **Windows x64 RC** đã được đóng gói để kiểm tra nội bộ nhưng chưa kiểm chứng runtime trên máy Windows x64 thật (chưa công bố hỗ trợ Windows chính thức; xem checklist trong [README-RELEASE.md](README-RELEASE.md)). **macOS Intel** chưa được đóng gói hoặc hỗ trợ.

Yêu cầu:

- macOS ARM64, Windows x64, hoặc Ubuntu 24.04 LTS x64 (xem thêm `README-RELEASE.md` cho bản phát hành v1.0.0; trên Ubuntu 24.04 LTS cần các gói hệ thống `libaio1t64`, `libnuma1`, `curl`, `xz-utils`).
- Node.js 24 trở lên.
- MySQL Community Server 8.4.11 cho macOS ARM64.
- Trình duyệt hiện đại có hỗ trợ Web Locks để chấm bài thi.

Tải Node.js 24 LTS tại [nodejs.org](https://nodejs.org/en/download/). Tải MySQL Community Server 8.4.11 bản macOS ARM64 từ [trang tải MySQL 8.4](https://dev.mysql.com/downloads/mysql/8.4.html) và xem [hướng dẫn cài native package trên macOS](https://dev.mysql.com/doc/refman/8.4/en/macos-installation-pkg.html). RC không phân phối binary MySQL. Cài MySQL vào vị trí mặc định `/usr/local/mysql`; nếu cài ở nơi khác, đặt biến `MYSQL_BASEDIR` tới thư mục chứa `bin/mysqld` trước khi mở launcher.

## Cài và chạy bản phát hành

1. Tải ZIP bản RC macOS ARM64 (`DB-Studio-v0.2.0-Final-Lab-Edition-macos-arm64-RC-Hardening.zip`) và giải nén (với gói kiểm thử nội bộ Windows x64 RC `DB-Studio-v0.2.0-Final-Lab-Edition-windows-x64-RC.zip`, xem hướng dẫn và checklist trong [README-RELEASE.md](README-RELEASE.md)).
2. Cài Node.js 24+ và MySQL Community Server 8.4.11 macOS ARM64 nếu máy chưa có.
3. Mở `START-DB-STUDIO.command`, chọn mở nếu macOS hỏi xác nhận.
4. Ứng dụng mở tại <http://127.0.0.1:4173>. SQL Lab ở `/#/sql`.
5. Giữ cửa sổ Terminal đang chạy. Nhấn `Ctrl+C` trong cửa sổ đó để dừng frontend, SQL Runner và MySQL sandbox.

Launcher khởi chạy MySQL riêng trên `127.0.0.1:33070`, SQL Runner trên `127.0.0.1:3100` và frontend trên `127.0.0.1:4173`. Không kết nối MySQL cá nhân; cổng 3306 bị chặn. Nếu cổng cần dùng đã bận, xem hướng dẫn lỗi trong Terminal và các log ở thư mục `logs/`. Không xóa file khóa thủ công khi Runner còn chạy.

Nếu MySQL/Runner offline, GK2 và phần lớn thư viện vẫn dùng được; SQL Lab không thể tạo sandbox, chạy SQL hoặc chấm tự động. Đóng DB Studio, kiểm tra Node/MySQL và lỗi cổng trong Terminal/log rồi mở launcher lại.

## Sử dụng

- **GK2:** lộ trình, luyện câu hỏi, thư viện Chương 4, thi thử và sổ tay lỗi sai.
- **CK Lý thuyết (trên nhánh `feature/sql-lab`):** thư viện kiến thức 33 bài (Chương 1–6), 78 câu hỏi đã xác minh (5 dạng: trắc nghiệm 1/nhiều đáp án, nhập số, trả lời ngắn, tự luận cấu trúc), thi thử trên máy tính với cấu hình linh hoạt, và lộ trình 30 ngày hợp nhất.
- **SQL Lab:** chọn bộ đề/câu, xem schema và hướng dẫn Open-book, nhập SQL, nhấn **Run SQL**, rồi **Chấm câu**. Sandbox được cấp riêng; nút **Reset dataset** khôi phục dữ liệu của sandbox đó.
- **Mock Exam:** tạo phiên thi thử SQL để chạy câu trả lời trong sandbox thi riêng, đánh dấu câu, nộp và xem báo cáo. Bài làm và báo cáo được lưu cục bộ; Self-Check do người học tự chấm.
- **MSSV.sql:** dùng nút xuất trong phiên để lưu bài; dùng nút nhập để xem trước ánh xạ rồi xác nhận. Ví dụ minh họa dùng MSSV giả `00000001`.
- **PDF:** Quick Reference và Open-book Handbook được kèm trong thư mục `docs/` của bản giải nén.

## Dữ liệu và nâng cấp từ v0.1.0

Tiến độ, bản nháp, lịch sử ôn tập, phiên thi và kết quả được lưu trong IndexedDB của trình duyệt (database `dbstudio_phase1`); tùy chọn giao diện dùng localStorage. Sandbox MySQL và cấu hình Runner nằm trong `.local-mysql/` của thư mục ứng dụng. Không đưa dữ liệu này lên máy chủ.

Giữ nguyên thư mục dữ liệu cũ và sao lưu trước khi nâng cấp. Dữ liệu trình duyệt gắn với origin: đổi địa chỉ hoặc cổng (ví dụ từ Vite `5174` sang bản phát hành `4173`) khiến trình duyệt hiện kho IndexedDB riêng, dù dữ liệu cũ vẫn còn ở origin trước đó. Vì vậy không cam kết tự động chuyển dữ liệu giữa v0.1.0 và RC này; hãy mở lại origin cũ để xem tiến độ trước khi chuyển.

## Dành cho người chạy từ source

```bash
npm install
npm run dev
```

Chạy full stack phát triển bằng `./scripts/dev-local.sh`; cần MySQL 8.4.11 cài tại `/usr/local/mysql`. Bản build RC có thể tạo bằng `npm run build && npm run release:package` trên macOS ARM64.

Chi tiết giới hạn và ghi chú phát hành: [RELEASE-NOTES-v0.2.0.md](RELEASE-NOTES-v0.2.0.md). Hướng dẫn dành cho gói RC: [README-RELEASE.md](README-RELEASE.md).
