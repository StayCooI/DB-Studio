# DB Studio — Complete Exam Edition (`v1.0.0`)

**Phiên bản:** [`v1.0.0`](https://github.com/yuhmad/DB-Studio/releases/tag/v1.0.0) · **Nền tảng:** `macOS ARM64` | `Windows x64` | `Linux x64` · **Kiểm chứng CI:** [Run `48040986544` — 3/3 OS Qualified (12/12 jobs)](https://github.com/yuhmad/DB-Studio/actions/runs/48040986544)

Ứng dụng học tập và luyện thi **Cơ sở dữ liệu (IT3090 / IT3290E)** chạy **cục bộ trên máy tính cá nhân**, tích hợp lộ trình ôn thi 30 ngày, lý thuyết Chương 1–6, ngân hàng câu hỏi thi thật, **SQL Lab chạy MySQL 8.4 thật trong sandbox cô lập với chấm bài tự động**, thi thử, **56 học liệu gốc** và lưu tiến độ bền vững — **dùng hoàn toàn offline sau lần thiết lập đầu tiên**.

**[Tải xuống v1.0.0](https://github.com/yuhmad/DB-Studio/releases/tag/v1.0.0)** · **[Bắt đầu nhanh](#cài-đặt-và-bắt-đầu-nhanh)** · **[Hướng dẫn sử dụng đầy đủ có ảnh](docs/user-guide.md)** · **[Kiểm tra SHA-256](https://github.com/yuhmad/DB-Studio/releases/download/v1.0.0/SHA256SUMS.txt)**

> *Công cụ ôn tập độc lập dành cho sinh viên, không phải tài liệu chính thức của nhà trường và không bảo đảm trùng khớp đề thi sắp tới.*

![Giao diện tổng quan DB Studio v1.0.0 với thanh điều hướng bên trái, 3 mốc đếm ngược kỳ thi và lộ trình ôn tập 30 ngày](docs/screenshots/v1.0.0/overview.webp)
*Giao diện **DB Studio v1.0.0 — Complete Exam Edition** (chế độ sáng **Ivory Light**, chụp trực tiếp từ bản phát hành macOS ARM64 v1.0.0 đã kiểm định với dữ liệu minh họa).*

---

## Mục lục

- [DB Studio là gì?](#db-studio-là-gì)
- [Tính năng nổi bật](#tính-năng-nổi-bật)
- [Tải xuống](#tải-xuống)
- [Cài đặt và bắt đầu nhanh](#cài-đặt-và-bắt-đầu-nhanh)
- [Hướng dẫn sử dụng có ảnh](#hướng-dẫn-sử-dụng-có-ảnh)
- [Học offline, lưu tiến độ & nâng cấp](#học-offline-lưu-tiến-độ--nâng-cấp)
- [FAQ & Khắc phục sự cố](#faq--khắc-phục-sự-cố)
- [Tương thích & Kiểm chứng](#tương-thích--kiểm-chứng)

---

## DB Studio là gì?

**DB Studio** được thiết kế cho sinh viên học môn **Cơ sở dữ liệu** — kể cả người mới **chưa quen GitHub, Node.js, MySQL hay dòng lệnh**. Thay vì phải mở rời rạc slide PDF, đề cũ, MySQL Workbench và tự kiểm tra đáp án thủ công, mọi bước ôn tập được gom vào một ứng dụng cục bộ duy nhất theo 3 chặng:

1. **Giữa kỳ 2 — Chương 4 (`GK2`):** phụ thuộc hàm, bao đóng, khóa dự tuyển, phủ tối thiểu, kiểm tra tách kết nối không mất thông tin (Chase) và dạng chuẩn 1NF/2NF/3NF/BCNF.
2. **Cuối kỳ Thực hành (`CK Lab`):** viết, chạy và chấm truy vấn SQL tự động trực tiếp trên **MySQL 8.4 thật** với bộ test nhiều trường hợp (cách ly hoàn toàn khỏi MySQL cổng `3306` trên máy bạn).
3. **Cuối kỳ Lý thuyết (`CK Lý thuyết`):** ôn kiến thức Chương 1–6, luyện câu hỏi trắc nghiệm / điền đáp án trích từ đề thi thật và thi thử bấm giờ trên máy.

Toàn bộ giao diện, SQL Runner, MySQL sandbox và dữ liệu học tập chạy tại `127.0.0.1` trên máy của bạn; không cần đăng nhập tài khoản, không gửi bài làm lên máy chủ từ xa.

---

## Tính năng nổi bật

- **Lộ trình ôn tập 30 ngày (`Lộ trình`):** chia 3 tab giai đoạn rõ ràng — **GK2 · Chương 4 (7 ngày)**, **CK Lab · MySQL 8.4 (7 ngày)** và **CK Lý thuyết · Ch.1–6 (16 ngày)** — có tùy chỉnh ngày thi, đếm ngược và theo dõi tiến độ thực tế.
- **Thư viện kiến thức (`Kiến thức`):** **36 bài học** đầy đủ từ Chương 1 đến Chương 6 (4 bài Ch.1–2, 4 bài Ch.3, 19 bài Ch.4 đã kiểm chứng bằng FD Engine, 3 bài Ch.5, 6 bài Ch.6) hiển thị công thức toán KaTeX và liên kết thẳng tới trang slide/tài liệu gốc.
- **Luyện tập có gợi ý & giải thích (`Luyện tập`):**
  - **91 câu GK2 (Chương 4)** đã xác minh (61 câu từ đề/slide + 30 biến thể luyện tập).
  - **278 câu CK Lý thuyết** đã xác minh (gồm **167 câu từ đề thi thật 2019–2025**, 27 câu bổ sung và 84 biến thể), hỗ trợ bộ lọc theo chương/nguồn, gợi ý từng bước và kiểm tra đáp án ngay.
- **SQL Lab & Chấm bài tự động (`SQL Lab`):** **276 bài SQL Lab** (cùng 2 bài fixture mẫu) và **38 mẫu bài học SQL** (`Thư viện SQL`), tích hợp **Monaco Editor**, **Schema Explorer**, nút **Khởi tạo sandbox**, **Run SQL**, **Reset dataset** và **Chấm bài** tự động đối chiếu nhiều test case trên MySQL 8.4 thật (24 slot hạn quyền, không chạy bằng `root`).
- **Thi thử bấm giờ (`Thi thử`):** 3 chế độ **GK2 (Ch.4)**, **CK Lab** (hỗ trợ nhập/xuất tệp bài làm `MSSV.sql`) và **CK Lý thuyết**, có cấu hình đề, đồng hồ đếm ngược, bảng điều hướng câu hỏi, nộp bài và màn hình báo cáo phân tích chi tiết.
- **Học liệu gốc & tài liệu cá nhân (`Kho tài liệu DB Studio`):** đóng gói sẵn **56 học liệu gốc** (`54` PDF + `2` JPG, tổng `141,857,068` bytes: 15 slide, 13 đề cuối kỳ, 4 đề giữa kỳ, 9 đề thi Lab, 6 tài liệu hướng dẫn Lab, 4 bài tập thực hành, 5 đề mẫu) cùng **14 bộ hình trực quan** (SVG/PNG/PDF). Bạn cũng có thể nạp thêm tài liệu PDF cá nhân (lưu cục bộ trên máy).
- **Sổ tay lỗi sai (`Sổ tay lỗi sai`):** tự động ghi nhận câu làm sai từ luyện tập, SQL Lab và thi thử kèm bài nộp gần nhất, phân loại lỗi và nút ôn lại.
- **Tra cứu nhanh (`SQL Cheat Sheet` & `Tài liệu SQL`):** bảng tóm tắt **11 nhóm lệnh MySQL 8.4** (chế độ 2 cột, in/xuất PDF A4) và **SQL Quick Reference** 38 bài.
- **Theo dõi tiến độ, sao lưu & giao diện Sáng / Tối:** tự động đồng bộ tiến độ cục bộ, hỗ trợ **Xuất / Nhập sao lưu JSON** trong **Cài đặt** và chuyển đổi nhanh giữa **Ivory Light (Sáng)** và **Ivory Dark (Tối)**.

---

## Tải xuống

> **Quan trọng:** Hãy tải **tệp bộ cài tương ứng với máy của bạn** trong bảng bên dưới. **Không** tải mục *Source code (zip / tar.gz)* tự động của GitHub vì gói đó chưa đóng gói giao diện web và thư viện chạy sẵn.

- Trang phát hành chính thức `v1.0.0`: https://github.com/yuhmad/DB-Studio/releases/tag/v1.0.0
- Trang bản phát hành mới nhất: https://github.com/yuhmad/DB-Studio/releases/latest

| Hệ điều hành | Tệp tải xuống chính thức | Định dạng | Dung lượng (bytes / MB) | Trình khởi chạy |
| :--- | :--- | :--- | ---: | :--- |
| **Windows x64** | [DB-Studio-v1.0.0-Complete-Exam-Edition-windows-x64.zip](https://github.com/yuhmad/DB-Studio/releases/download/v1.0.0/DB-Studio-v1.0.0-Complete-Exam-Edition-windows-x64.zip) | `.zip` | `150,245,956` (~150.2 MB) | `START-DB-STUDIO.cmd` |
| **macOS ARM64** *(Apple Silicon M1–M4)* | [DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64.zip](https://github.com/yuhmad/DB-Studio/releases/download/v1.0.0/DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64.zip) | `.zip` | `150,579,683` (~150.6 MB) | `START-DB-STUDIO.command` |
| **Linux x64** *(Ubuntu 24.04 LTS)* | [DB-Studio-v1.0.0-Complete-Exam-Edition-linux-x64.tar.gz](https://github.com/yuhmad/DB-Studio/releases/download/v1.0.0/DB-Studio-v1.0.0-Complete-Exam-Edition-linux-x64.tar.gz) | `.tar.gz` | `148,420,830` (~148.4 MB) | `START-DB-STUDIO.sh` |
| **Bảng mã SHA-256** | [SHA256SUMS.txt](https://github.com/yuhmad/DB-Studio/releases/download/v1.0.0/SHA256SUMS.txt) | `.txt` | `364` bytes | Kiểm tra toàn vẹn |

<details>
<summary>Xem mã SHA-256 chính thức để đối chiếu</summary>

```text
6e6e4818c12f77b664abeaa1ee84baed90fc2e8db383c8ae92e1e6af4e50a50d  DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64.zip
44ec9323bc2a78784cd7c74661436f17584d73945740f7027f969a55f8224c1e  DB-Studio-v1.0.0-Complete-Exam-Edition-windows-x64.zip
92f1080315650255646cf2eb34afcafc2148622f7b7dc2bb11e955d1280365bc  DB-Studio-v1.0.0-Complete-Exam-Edition-linux-x64.tar.gz
```

</details>

*Lưu ý về dung lượng tải lần đầu:* Các gói trên **không** nhúng sẵn binary Node.js hay MySQL. Nếu máy bạn đã có **Node.js 24 LTS+** và **MySQL Server 8.4**, ứng dụng sẽ chạy ngay mà không cần tải thêm. Nếu thiếu, trình thiết lập **Zero-Node One-Click Setup** sẽ hỏi ý kiến xác nhận của bạn trước khi tải trực tiếp từ `nodejs.org` và `downloads.mysql.com` (xác minh SHA-256 bắt buộc):

- **Windows x64:** ~319 MB (Node.js `24.23.0` ~37.8 MB + MySQL `8.4.11` ~281.2 MB)
- **macOS ARM64:** ~221 MB (Node.js `24.23.0` ~53.2 MB + MySQL `8.4.11` ~168.0 MB)
- **Linux x64:** ~112 MB (Node.js `24.23.0` ~32.3 MB + MySQL `8.4.11` ~79.8 MB)

---

## Cài đặt và bắt đầu nhanh

> **Lưu ý tên thư mục sau khi giải nén:** Để giữ nguyên vẹn byte của bản phát hành đã kiểm định CI (không đóng gói lại), thư mục bên trong tệp nén vẫn mang hậu tố `-RC` (ví dụ `DB-Studio-v1.0.0-Complete-Exam-Edition-windows-x64-RC`). Đây là điều bình thường. Luôn chạy bằng **tài khoản người dùng thường** (không dùng Administrator / `sudo`) và **không tắt** phần mềm diệt virus hay tường lửa.

### Windows x64

1. Tải `DB-Studio-v1.0.0-Complete-Exam-Edition-windows-x64.zip` và (khuyến nghị) kiểm tra SHA-256 trong PowerShell:
   ```powershell
   Get-FileHash .\DB-Studio-v1.0.0-Complete-Exam-Edition-windows-x64.zip -Algorithm SHA256
   ```
2. **Giải nén toàn bộ** tệp ZIP ra một thư mục cố định trên ổ **NTFS** cục bộ (không chạy trực tiếp bên trong cửa sổ xem trước ZIP). Khuyến nghị đường dẫn ngắn gọn, không dấu (ví dụ `C:\DB-Studio\`) nếu máy tắt hỗ trợ tên ngắn 8.3 NTFS.
3. Mở thư mục `DB-Studio-v1.0.0-Complete-Exam-Edition-windows-x64-RC` và nhấp đúp **`START-DB-STUDIO.cmd`**.
4. Nếu máy thiếu Node.js 24 hoặc MySQL 8.4, giữ kết nối Internet, đọc kỹ nguồn tải + dung lượng + mã SHA-256 hiển thị trong cửa sổ thiết lập và **xác nhận đồng ý** để tải cài đặt vào thư mục người dùng (`%LOCALAPPDATA%\DB Studio`).
5. Chờ thông báo sẵn sàng rồi truy cập `http://127.0.0.1:4273/#/` trên trình duyệt hiện đại (giữ cửa sổ terminal đang mở).
6. Khi học xong, quay lại cửa sổ terminal và nhấn **`Ctrl+C`** để dừng an toàn frontend, SQL Runner và MySQL sandbox.

### macOS ARM64 (Apple Silicon)

1. Tải `DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64.zip` và (khuyến nghị) kiểm tra SHA-256 trong Terminal:
   ```bash
   shasum -a 256 DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64.zip
   ```
2. Giải nén tệp ZIP để được thư mục `DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64-RC`.
3. Nhấp đúp **`START-DB-STUDIO.command`** (hoặc chạy `./START-DB-STUDIO.command` trong Terminal). Nếu macOS hiển thị hộp thoại xác nhận cho ứng dụng tải từ Internet, xác nhận mở theo quy trình bảo mật chuẩn của macOS (không tắt SIP hay các cơ chế bảo vệ hệ thống).
4. Ở lần đầu, nếu thiếu Node.js 24 hoặc MySQL 8.4, xác nhận tải runtime chính thức vào `~/Library/Application Support/DB Studio`.
5. Truy cập `http://127.0.0.1:4273/#/` (mở tự động nếu trình duyệt mặc định sẵn sàng).
6. Nhấn **`Ctrl+C`** trong cửa sổ Terminal để đóng an toàn trước khi tắt máy.

### Linux x64 (Ubuntu 24.04 LTS)

1. Tải `DB-Studio-v1.0.0-Complete-Exam-Edition-linux-x64.tar.gz`, đối chiếu SHA-256 và cài các gói hệ thống cần thiết nếu thiếu:
   ```bash
   sha256sum DB-Studio-v1.0.0-Complete-Exam-Edition-linux-x64.tar.gz
   sudo apt-get update && sudo apt-get install -y libaio1t64 libnuma1 curl xz-utils
   ```
2. Giải nén và chạy bằng tài khoản người dùng thường (không dùng `sudo` cho launcher):
   ```bash
   tar -xzf DB-Studio-v1.0.0-Complete-Exam-Edition-linux-x64.tar.gz
   cd DB-Studio-v1.0.0-Complete-Exam-Edition-linux-x64-RC
   ./START-DB-STUDIO.sh
   ```
3. Đọc thông tin nguồn tải & SHA-256, xác nhận cài runtime vào `~/.local/share/db-studio` (hoặc `$XDG_DATA_HOME/db-studio`) nếu máy chưa có.
4. Mở `http://127.0.0.1:4273/#/`. Khi xong, nhấn **`Ctrl+C`** trong terminal để dừng sạch toàn bộ tiến trình.

---

## Hướng dẫn sử dụng có ảnh

Dưới đây là tóm tắt nhanh các luồng học chính (toàn bộ ảnh bên dưới được chụp trực tiếp từ bản **macOS ARM64 v1.0.0** đã kiểm định). Xem đầy đủ **10 luồng từng bước với toàn bộ 16 ảnh minh họa** tại **[docs/user-guide.md](docs/user-guide.md)**.

### 1. Theo dõi tiến độ & chọn lộ trình ôn thi
1. Mở mục **Lộ trình** trên thanh điều hướng bên trái.
2. Chọn một trong 3 tab giai đoạn (**GK2 · Chương 4**, **CK Lab · MySQL 8.4**, **CK Lý thuyết · Ch.1–6**) và nhấn vào ngày cần học.
3. Kiểm tra thẻ **Tiến độ thực tế** cập nhật tự động từ bài học, câu hỏi và đề thi thử bạn đã hoàn thành.

![Thẻ theo dõi tiến độ thực tế và điều hướng lộ trình CK Lý thuyết](docs/screenshots/v1.0.0/dashboard.webp)
*Tiến độ thực tế được tổng hợp trực tiếp từ dữ liệu học tập cục bộ trên máy.*

### 2. Đọc lý thuyết & mở nguồn gốc
1. Vào **Tra cứu → Kiến thức** để duyệt **36 bài học** (Chương 1–6).
2. Đọc định nghĩa, định lý (hiển thị KaTeX), ví dụ minh họa và nhấn vào thẻ **Tài liệu gốc cần đọc** để xem đúng trang slide offline.

![Màn hình Thư viện kiến thức hiển thị bài Hệ tiên đề Armstrong và Bao đóng với công thức KaTeX](docs/screenshots/v1.0.0/theory-lesson.webp)
*Bài học Chương 4 gắn nhãn kiểm chứng FD Engine kèm liên kết trực tiếp tới slide gốc offline.*

### 3. Luyện trắc nghiệm & xem gợi ý / kiểm tra đáp án
1. Vào **Luyện tập → CK Lý thuyết** (hoặc **GK2 (Ch.4)**), chọn bộ lọc (ví dụ *Đề thi thật* — 167/278 câu).
2. Chọn phương án, mở **Gợi ý từng bước** khi cần, rồi nhấn **Kiểm tra đáp án** và dùng **Câu tiếp** để chuyển câu.

![Giao diện luyện trắc nghiệm CK Lý thuyết với câu hỏi tính bao đóng từ đề thi thật](docs/screenshots/v1.0.0/multiple-choice-practice.webp)
*Luyện câu hỏi từ đề thi thật kèm bộ lọc theo chương/mức ưu tiên và vùng nháp tính toán.*

### 4. Thực hành SQL & chấm bài tự động trên MySQL 8.4
1. Vào **Luyện tập → SQL Lab**, chọn bộ đề (ví dụ *Đề CK 20242 — DangKyHoc*) và câu hỏi (ví dụ *B.2*).
2. Nhấn **Khởi tạo sandbox** để cấp cơ sở dữ liệu MySQL 8.4 riêng cho câu đó.
3. Viết truy vấn trong **Monaco Editor**, nhấn **Run SQL** để xem bảng kết quả MySQL thực tế.
4. Nhấn **Chấm bài** để hệ thống chạy tự động toàn bộ test case ẩn/hiện và phản hồi điểm chi tiết. Trình soạn thảo giữ nguyên chiều cao đầy đủ để cuộn mượt; bạn có thể nhấn **`Thu gọn` / `Mở rộng`**, đóng tạm khung kết quả bằng **`×`** (*Đóng kết quả chấm bài*), và mở lại tức thì bằng **`Xem kết quả chấm bài`** trên thanh công cụ (không gửi lại request chấm).

![SQL Lab hiển thị Monaco Editor với truy vấn mẫu và bảng kết quả MySQL 8.4](docs/screenshots/v1.0.0/sql-practice.webp)
*Chạy truy vấn trực tiếp trên MySQL 8.4.11 sandbox cô lập, xem đồng thời lược đồ bảng, mã SQL và kết quả trả về.*

![SQL Lab hiển thị kết quả chấm bài Đạt 2/2 test case](docs/screenshots/v1.0.0/sql-grading-pass.webp)
*Phản hồi **Chấm bài** tự động trên nhiều bộ dữ liệu kiểm thử (kèm ảnh minh họa trường hợp chưa đạt trong [hướng dẫn đầy đủ](docs/user-guide.md)).*

### 5. Thi thử bấm giờ & báo cáo kết quả
1. Vào **Thi thử → CK Lý thuyết** (hoặc **GK2 (Ch.4)**, **CK Lab**), chọn cấu hình đề và nhấn **Bắt đầu làm bài**.
2. Làm bài với đồng hồ đếm ngược, nhấn **Nộp bài → Nộp bài ngay** để xem điểm số, phân tích chi tiết từng câu và tự động lưu câu sai vào **Sổ tay lỗi sai**.

![Màn hình báo cáo kết quả sau khi nộp bài thi thử CK Lý thuyết](docs/screenshots/v1.0.0/mock-exam-results.webp)
*Màn hình kết quả thi thử cho phép rà soát từng câu đúng/sai và ôn lại ngay các nội dung yếu.*

### 6. Chế độ tối (Ivory Dark)
Nhấn nút chuyển giao diện ở thanh công cụ để chuyển nhanh giữa **Ivory Light (Sáng)** và **Ivory Dark (Tối)** cho các buổi luyện SQL ban đêm.

![Giao diện SQL Lab ở chế độ tối Ivory Dark với kết quả chấm bài đạt](docs/screenshots/v1.0.0/dark-mode.webp)
*Chế độ tối **Ivory Dark** giúp giảm chói mắt khi viết và gỡ lỗi SQL trong thời gian dài.*

👉 **Xem toàn bộ hướng dẫn từng bước (bao gồm Sổ tay lỗi sai, 56 học liệu gốc & cảnh báo đáp án, SQL Cheat Sheet, sao lưu JSON và chấm bài SQL sai):** **[docs/user-guide.md](docs/user-guide.md)**

---

## Học offline, lưu tiến độ & nâng cấp

- **Hoạt động offline sau thiết lập:** Sau khi thiết lập lần đầu thành công (tệp `runtime/setup-verified.json` được ghi nhận), mọi lần mở lại đều chạy **cục bộ không cần Internet** — không kiểm tra cập nhật, không tải lại runtime; vẫn chạy/chấm SQL, thi thử và mở 56 học liệu gốc bình thường.
- **Vị trí lưu dữ liệu tách biệt (`<USER_DATA_HOME>`):**
  - **Windows x64:** `%LOCALAPPDATA%\DB Studio`
  - **macOS ARM64:** `~/Library/Application Support/DB Studio`
  - **Linux x64:** `$XDG_DATA_HOME/db-studio` hoặc `~/.local/share/db-studio`
  - Gồm các thư mục con độc lập: `runtime/` (Node/MySQL do DB Studio quản lý), `mysql-p<cổng>/` (sandbox MySQL riêng), `progress/` (`user-progress.json` + tối đa 5 bản sao lưu xoay vòng), `personal-docs/blobs/` (tài liệu PDF cá nhân) và `profile.lock.json`.
- **Bảo toàn dữ liệu & một phiên ghi duy nhất:** Trình duyệt lưu cache tại IndexedDB (`dbstudio_phase1`, gắn theo origin `http://127.0.0.1:4273`) và đồng bộ về `<USER_DATA_HOME>/progress/`. DB Studio chỉ cho phép **1 cửa sổ launcher** ghi vào cùng một hồ sơ tại một thời điểm (khóa cấp kernel) để tránh hỏng dữ liệu. Trước khi đổi máy hoặc cài lại hệ điều hành, hãy vào **Cài đặt → Xuất sao lưu JSON**.
- **Nâng cấp / gỡ cài đặt an toàn (không có auto-updater):** Các bản đã tải không tự cập nhật. Để cập nhật từ bản `v1.0.0` gốc, hãy đóng bản cũ bằng **`Ctrl+C`**, tải lại gói phân phối đầy đủ từ cùng trang Release `v1.0.0` và giải nén vào **thư mục ứng dụng riêng**. Khi runtime Node.js `24.23.0` / MySQL `8.4.11` và hồ sơ `<USER_DATA_HOME>` còn hợp lệ (cùng tài khoản thường & origin `http://127.0.0.1:4273`), toàn bộ dữ liệu học tập và runtime được giữ nguyên và tái sử dụng offline — đã kiểm chứng trên 3/3 OS (Run `48040986544`). Giữ tạm thư mục ứng dụng cũ cho đến khi kiểm tra xong; nếu runtime bị hỏng, thiếu hoặc không tương thích, trình thiết lập có thể yêu cầu cài lại. Nếu gỡ cài đặt, chỉ xóa thư mục ứng dụng (và tùy chọn `runtime/`, `mysql-p*/`); giữ lại `progress/` và `personal-docs/` nếu muốn bảo toàn lịch sử học tập. *(Chuyển dữ liệu từ `v0.1.0` ở cổng khác: mở bản cũ, xuất sao lưu JSON rồi nhập sang bản mới.)*

---

## FAQ & Khắc phục sự cố

<details>
<summary><strong>1. Tôi nên chọn tải tệp nào cho máy của mình?</strong></summary>

- **Windows PC / Laptop (Intel/AMD 64-bit):** tải `...-windows-x64.zip`. *(Chưa hỗ trợ Windows ARM64.)*
- **Mac dùng chip Apple Silicon (M1, M2, M3, M4):** tải `...-macos-arm64.zip`. *(Chưa hỗ trợ Mac Intel x86_64.)*
- **Linux 64-bit (đã kiểm chứng trên Ubuntu 24.04 LTS):** tải `...-linux-x64.tar.gz`.

</details>

<details>
<summary><strong>2. Máy tôi chưa cài Node.js và MySQL — có cần cài tay trước không?</strong></summary>

Không bắt buộc. Trình khởi chạy có cơ chế **Zero-Node Setup** tự động phát hiện thành phần thiếu, hiển thị rõ URL chính thức (`nodejs.org`, `downloads.mysql.com`), dung lượng và mã SHA-256 rồi chỉ tải sau khi bạn **đồng ý**. Nếu máy đã có sẵn Node.js 24+ hoặc MySQL 8.4 (cài tại đường dẫn chuẩn, hoặc đặt biến `MYSQL_BASEDIR`), DB Studio tái sử dụng ngay và vẫn tạo sandbox riêng tách khỏi cổng `3306`.

</details>

<details>
<summary><strong>3. Rớt mạng khi tải runtime lần đầu thì xử lý thế nào?</strong></summary>

Các tệp tải tạm được cô lập trong `<USER_DATA_HOME>/tmp-setup/sessions/<sessionId>/` và xác minh SHA-256 trước khi giải nén nên không làm hỏng `runtime/` hay tiến độ học. Khi có Internet trở lại, chỉ cần mở lại trình khởi chạy để tải tiếp / thử lại an toàn.

</details>

<details>
<summary><strong>4. Báo lỗi <code>PROFILE_LOCK_CONFLICT</code> (hồ sơ đang được dùng)</strong></summary>

Một cửa sổ DB Studio khác đang mở trên cùng hồ sơ dữ liệu. Hãy đóng cửa sổ cũ bằng **`Ctrl+C`** rồi mở lại. Nếu muốn mở song song một **bản xem thử cô lập hoàn toàn** (không chạm dữ liệu chính), chạy với `DBSTUDIO_PREVIEW=1` và cổng khác, ví dụ:
- macOS / Linux: `DBSTUDIO_PREVIEW=1 DBSTUDIO_WEB_PORT=4280 DBSTUDIO_RUNNER_PORT=3180 ./START-DB-STUDIO.sh`
- Windows (cmd): `set DBSTUDIO_PREVIEW=1 && set DBSTUDIO_WEB_PORT=4280 && set DBSTUDIO_RUNNER_PORT=3180 && START-DB-STUDIO.cmd`

</details>

<details>
<summary><strong>5. Báo lỗi xung đột cổng (<code>PORT_CONFLICT</code> — mặc định 4273 / 3173 / 33074–33089)</strong></summary>

Đặt biến môi trường đổi cổng web và SQL Runner khi mở launcher (ví dụ `DBSTUDIO_WEB_PORT=4280`, `DBSTUDIO_RUNNER_PORT=3180`). Lưu ý dữ liệu trình duyệt (IndexedDB) gắn theo cổng/origin; tiến độ trên đĩa vẫn nằm ở `<USER_DATA_HOME>/progress/`.

</details>

<details>
<summary><strong>6. Mã SHA-256 kiểm tra không khớp sau khi tải về</strong></summary>

**Không chạy** tệp bị lệch checksum. Xóa tệp vừa tải, tải lại trực tiếp từ trang [Releases v1.0.0](https://github.com/yuhmad/DB-Studio/releases/tag/v1.0.0) và so sánh lại với `SHA256SUMS.txt`.

</details>

<details>
<summary><strong>7. Cách tắt an toàn và mở lại khi mất mạng</strong></summary>

Luôn nhấn **`Ctrl+C`** trong cửa sổ terminal launcher và chờ thông báo đã dừng (không tắt ngang cửa sổ nếu không cần thiết). Lần sau mở lại trình khởi chạy như bình thường — không cần Internet sau khi đã thiết lập xong.

</details>

<details>
<summary><strong>8. Cách báo lỗi an toàn & thông tin giấy phép</strong></summary>

- Khi gửi báo lỗi qua [GitHub Issues](https://github.com/yuhmad/DB-Studio/issues), hãy ghi rõ hệ điều hành, phiên bản `v1.0.0`, bước tái hiện và mã lỗi tóm tắt (ví dụ `PORT_CONFLICT`, `MISSING_DEPENDENCY`). **Không** đính kèm mật khẩu, token, tệp `.secret`/`.env`, `user-progress.json` hay tài liệu cá nhân của bạn.
- **Giấy phép:** Kho lưu trữ hiện chưa đính kèm tệp `LICENSE` gốc riêng cho mã nguồn DB Studio (vui lòng không tự suy diễn điều khoản mã nguồn mở khi chưa có công bố chính thức). Danh mục giấy phép các thư viện bên thứ ba và runtime tải riêng (Node.js — MIT; MySQL Community Server 8.4 — GPL-2.0-only kèm Universal FOSS Exception) được ghi đầy đủ trong tệp `THIRD-PARTY-NOTICES.txt` bên trong gói tải về.

</details>

---

## Tương thích & Kiểm chứng

| Nền tảng | Môi trường CI đã kiểm chứng | Kết quả Run [`48040986544`](https://github.com/yuhmad/DB-Studio/actions/runs/48040986544) | Ghi chú phạm vi |
| :--- | :--- | :--- | :--- |
| **macOS ARM64** | `macos-15` (Darwin 24.6.0 ARM64) | **`QUALIFIED`** (`324/324` Vitest, `40/40` active release/guard tests, Browser Smoke `11/11`, H1 UX Chromium `16/16` + WebKit `16/16`, Zero-Node `33.07s`, `sandbox-exec` offline `6.20s`, Upgrade+Rollback PASS `2.75s`/`4.31s`) | Chỉ dành cho Apple Silicon; **chưa hỗ trợ macOS Intel**. |
| **Windows x64** | `windows-latest` (Windows NT 10.0.26100.0 x64) | **`QUALIFIED`** (`324/324` Vitest, `29/29` active Win release/guard PS5.1 tests, Browser Smoke `11/11`, H1 UX Chromium `16/16`, Zero-Node `127.49s`, Firewall offline `30.93s`, Upgrade+Rollback PASS `15.05s`/`13.36s`) | Đã kiểm chứng trên runner CI; **chưa kiểm chứng mọi phiên bản Windows 10/11**. Chưa hỗ trợ Windows ARM64. |
| **Linux x64** | `ubuntu-24.04` x64 | **`QUALIFIED`** (`324/324` Vitest, `40/40` active release/guard tests, Browser Smoke `11/11`, H1 UX Chromium `16/16`, Zero-Node `39.55s`, `unshare -n` offline `5.83s`, Upgrade+Rollback PASS `1.55s`/`3.64s`) | Đã kiểm chứng trên Ubuntu 24.04 LTS x64; distro khác có thể cần thư viện tương đương (`libaio`, `libnuma`, `curl`, `xz-utils`). |

- **Commit phát hành (tag `v1.0.0`):** `10c6359e0da895555b62b3d44cbdeb1dd10184ac` *(thay thế tại chỗ bản gốc `1c2c0a71eb42980d3815443bfdcf4f60fc10f8cb` / Run `47934727634`)*
- **Giới hạn đã công bố minh bạch:**
  - Trên Windows, đường dẫn có dấu tiếng Việt yêu cầu ổ NTFS hỗ trợ bí danh ngắn ASCII (8.3 short alias) do giới hạn code-page cũ của MySQL; nếu môi trường tắt 8.3 short name, hãy dùng đường dẫn không dấu.
  - Kết quả kiểm định CI là kiểm định phát hành trên các môi trường runner nêu trên, không bảo đảm bao phủ mọi cấu hình phần cứng/OS hay kịch bản bảo mật; `0` cảnh báo `npm audit` tại thời điểm build không đồng nghĩa với bảo mật tuyệt đối.
  - Các bài mẫu `sample-qlda-b2`, `sample-qlkh-b2` và 4 câu trắc nghiệm đề gốc có dữ kiện chưa nhất quán được gắn nhãn rõ và tách khỏi ngân hàng chấm chuẩn.
- **Chạy từ mã nguồn (dành cho người phát triển):** cần Node.js 24+ và MySQL 8.4.11 (`npm install && npm run dev`, hoặc `./scripts/dev-local.sh` trên macOS). Xem thêm ghi chú kỹ thuật trong [README-RELEASE.md](README-RELEASE.md).
