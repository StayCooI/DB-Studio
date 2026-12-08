# Hướng dẫn sử dụng DB Studio v1.0.0 — Từng bước có ảnh minh họa

Tài liệu này hướng dẫn đầy đủ từng bước cách cài đặt và sử dụng **DB Studio v1.0.0 — Complete Exam Edition** trên máy cá nhân. Toàn bộ **16 ảnh màn hình** bên dưới được chụp trực tiếp ở chiều rộng `1440px` (`1440×900`, riêng 4 màn hình SQL Lab chụp `1440×1050`) từ bản phát hành **macOS ARM64 v1.0.0** đã kiểm định (riêng 3 ảnh SQL Lab cập nhật `sql-grading-pass.webp`, `sql-grading-fail.webp`, `dark-mode.webp` được chụp từ gói CI `macos-arm64` ứng viên `737e297c` có mã nguồn giao diện `src/` giống hệt từng byte với bản phát hành cuối `10c6359e` — Run `48040986544`; dữ liệu học tập minh họa tổng hợp).

- Quay lại trang chính: [README.md](../README.md)
- Trang tải bộ cài chính thức `v1.0.0`: https://github.com/yuhmad/DB-Studio/releases/tag/v1.0.0

---

## Mục lục

- [0. Chuẩn bị & Cài đặt nhanh](#0-chuẩn-bị--cài-đặt-nhanh)
- [1. Tổng quan & Bảng điều khiển (Dashboard)](#1-tổng-quan--bảng-điều-khiển-dashboard)
- [2. Lộ trình ôn thi 30 ngày](#2-lộ-trình-ôn-thi-30-ngày)
- [3. Học lý thuyết (36 bài Ch.1–6)](#3-học-lý-thuyết-36-bài-ch16)
- [4. Luyện trắc nghiệm & xem gợi ý / giải thích](#4-luyện-trắc-nghiệm--xem-gợi-ý--giải-thích)
- [5. Thực hành SQL trên MySQL 8.4](#5-thực-hành-sql-trên-mysql-84)
- [6. Chấm bài SQL tự động (Đạt & Chưa đạt)](#6-chấm-bài-sql-tự-động-đạt--chưa-đạt)
- [7. Thi thử bấm giờ & xem báo cáo kết quả](#7-thi-thử-bấm-giờ--xem-báo-cáo-kết-quả)
- [8. Học liệu gốc (56 tài liệu) & cảnh báo đáp án](#8-học-liệu-gốc-56-tài-liệu--cảnh-báo-đáp-án)
- [9. Sổ tay lỗi sai](#9-sổ-tay-lỗi-sai)
- [10. SQL Cheat Sheet (Tra cứu nhanh & in A4)](#10-sql-cheat-sheet-tra-cứu-nhanh--in-a4)
- [11. Lưu tiến độ, sao lưu JSON & học offline](#11-lưu-tiến-độ-sao-lưu-json--học-offline)
- [12. Giao diện chế độ tối (Ivory Dark)](#12-giao-diện-chế-độ-tối-ivory-dark)

---

## 0. Chuẩn bị & Cài đặt nhanh

1. Tải đúng gói nhị phân theo máy từ [Releases v1.0.0](https://github.com/yuhmad/DB-Studio/releases/tag/v1.0.0) và đối chiếu mã SHA-256 với [SHA256SUMS.txt](https://github.com/yuhmad/DB-Studio/releases/download/v1.0.0/SHA256SUMS.txt).
2. **Giải nén hoàn chỉnh** ra thư mục cục bộ cố định (không chạy trực tiếp trong tệp ZIP). Thư mục bên trong giữ nguyên hậu tố `-RC` từ bản build đã kiểm định CI:
   - **Windows x64:** `DB-Studio-v1.0.0-Complete-Exam-Edition-windows-x64-RC\` → mở **`START-DB-STUDIO.cmd`** *(ổ NTFS; khuyến nghị đường dẫn không dấu nếu máy tắt 8.3 short path)*.
   - **macOS ARM64 (Apple Silicon):** `DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64-RC/` → mở **`START-DB-STUDIO.command`**.
   - **Linux x64 (Ubuntu 24.04):** cài gói `libaio1t64 libnuma1 curl xz-utils` nếu thiếu, giải nén `DB-Studio-v1.0.0-Complete-Exam-Edition-linux-x64-RC/` → chạy **`./START-DB-STUDIO.sh`**.
3. **Ở lần chạy đầu tiên** (cần Internet nếu máy chưa cài Node.js 24 LTS+ hoặc MySQL 8.4): đọc danh sách thành phần, URL tải HTTPS chính thức (`nodejs.org`, `downloads.mysql.com`), dung lượng và mã SHA-256 rồi xác nhận đồng ý cài vào thư mục người dùng.
4. Giữ cửa sổ terminal đang mở và truy cập **`http://127.0.0.1:4273/#/`**.

---

## 1. Tổng quan & Bảng điều khiển (Dashboard)

**Mục đích:** Nắm toàn bộ cấu trúc ứng dụng, thời gian còn lại tới từng kỳ thi và vị trí bắt đầu học ngay khi vừa mở app.

**Các bước thao tác:**
1. Quan sát **thanh điều hướng bên trái** gồm 6 nhóm chính: **Lộ trình**, **Luyện tập** (`GK2 (Ch.4)`, `SQL Lab`, `CK Lý thuyết`), **Thi thử** (`GK2 (Ch.4)`, `CK Lab`, `CK Lý thuyết`), **Tra cứu** (`Kiến thức`, `Thư viện SQL`, `Tài liệu SQL`, `SQL Cheat Sheet`), **Sổ tay lỗi sai** và **Cài đặt**.
2. Xem **3 thẻ đếm ngược kỳ thi** phía trên (*GK2 · Ch.4*, *Lab SQL*, *CK Lý thuyết*). Bạn có thể đổi ngày thi thực tế của mình trong **Cài đặt**.
3. Cuộn xuống khu vực **Tiến độ thực tế** để theo dõi số ngày đã hoàn thành, số câu đã luyện và số đề thi thử đã nộp (cập nhật trực tiếp từ dữ liệu trên máy).

![Màn hình tổng quan DB Studio v1.0.0 sau khi khởi chạy](screenshots/v1.0.0/overview.webp)
*Hình 1a — Giao diện tổng quan đầu tiên tại `http://127.0.0.1:4273/#/` với thanh điều hướng đầy đủ và 3 mốc đếm ngược.*

![Khu vực Tiến độ thực tế tổng hợp từ dữ liệu học tập cục bộ](screenshots/v1.0.0/dashboard.webp)
*Hình 1b — Khu vực **Tiến độ thực tế** hiển thị tỷ lệ hoàn thành, câu đã làm và đề thi thử đã nộp.*

---

## 2. Lộ trình ôn thi 30 ngày

**Mục đích:** Chọn đúng chặng ôn thi phù hợp với lịch học hiện tại và thực hiện từng nhiệm vụ mỗi ngày mà không bị quá tải.

**Các bước thao tác:**
1. Tại màn hình **Lộ trình**, chọn 1 trong 3 tab:
   - **GK2 · Chương 4 (7 ngày):** phụ thuộc hàm, bao đóng, khóa dự tuyển, phủ tối thiểu, chuẩn hóa.
   - **CK Lab · MySQL 8.4 (7 ngày):** DDL/DML, truy vấn `SELECT`, `JOIN`, `GROUP BY`, View, Procedure, Trigger và thi thử SQL.
   - **CK Lý thuyết · Ch.1–6 (16 ngày):** ôn tập toàn bộ 6 chương, ưu tiên đề thi thật 2019–2025.
2. Ở cột danh sách bên phải, nhấp chọn **Ngày** muốn học.
3. Ở khung chi tiết bên trái, thực hiện lần lượt các mục: đọc **Tài liệu gốc trọng tâm trong ngày** (*Có sẵn offline*), đọc bài lý thuyết và nhấn nút mở thẳng danh sách câu hỏi luyện tập của ngày đó.

![Tab lộ trình CK Lab MySQL 8.4 gồm danh sách 7 ngày và nhiệm vụ chi tiết](screenshots/v1.0.0/study-roadmap.webp)
*Hình 2 — Lộ trình **CK Lab · MySQL 8.4 (7 ngày)** với danh sách ngày học bên phải và nhiệm vụ chi tiết bên trái.*

---

## 3. Học lý thuyết (36 bài Ch.1–6)

**Mục đích:** Nắm chắc khái niệm, định lý, thuật toán chuẩn hóa Chương 4 (đã kiểm chứng bằng FD Engine) và đối chiếu trực tiếp với slide gốc.

**Các bước thao tác:**
1. Mở **Tra cứu → Kiến thức** trên thanh điều hướng bên trái.
2. Chọn bài học từ danh mục **36 bài (Ch.1–6)** ở cột trái (có thể tìm kiếm theo từ khóa tiếng Việt không dấu).
3. Nhấn vào mục **Tài liệu gốc cần đọc** ở đầu bài nếu muốn mở đúng số trang slide/giáo trình offline đi kèm.
4. Đọc các phần kiến thức, công thức toán KaTeX, ví dụ mẫu và nhấn đánh dấu đã đọc khi hoàn thành để cập nhật tiến độ.

![Thư viện kiến thức hiển thị bài 02 Hệ tiên đề Armstrong và Bao đóng](screenshots/v1.0.0/theory-lesson.webp)
*Hình 3 — Bài học **Hệ tiên đề Armstrong & Bao đóng F+** với công thức KaTeX, nhãn `Đã kiểm chứng FD Engine` và liên kết `Có sẵn offline` tới slide Chương 4.*

---

## 4. Luyện trắc nghiệm & xem gợi ý / giải thích

**Mục đích:** Luyện tập **278 câu CK Lý thuyết** (gồm **167 câu đề thi thật 2019–2025**) và **91 câu GK2 (Ch.4)** với phản hồi ngay lập tức.

**Các bước thao tác:**
1. Mở **Luyện tập → CK Lý thuyết** (hoặc **Luyện tập → GK2 (Ch.4)** cho các dạng bài Chương 4).
2. Dùng thanh lọc phía trên để chọn *Tất cả* hoặc *Đề thi thật*, lọc theo chương/dạng câu hỏi.
3. Đọc đề bài (có thể ghi chú nhanh vào **Vùng nháp tính toán** nếu cần) và nhấp chọn một phương án (`A`, `B`, `C`, `D`).
4. Nếu chưa chắc chắn, nhấn **Mở gợi ý** trong khung **Gợi ý từng bước** để xem định hướng tư duy.
5. Nhấn **Kiểm tra đáp án** để xem phản hồi đúng/sai; câu làm sai tự động được ghi vào **Sổ tay lỗi sai**. Nhấn **Đánh dấu ôn lại** nếu muốn ghim câu khó, hoặc **Lưu nháp** / **Câu tiếp** để sang câu mới.

![Màn hình luyện trắc nghiệm CK Lý thuyết trước khi kiểm tra đáp án](screenshots/v1.0.0/multiple-choice-practice.webp)
*Hình 4a — Giao diện luyện tập câu hỏi trắc nghiệm từ đề thi thật kèm bộ lọc, gợi ý từng bước và 4 lựa chọn A–D.*

![Màn hình sau khi chọn đáp án, kiểm tra và mở gợi ý hướng tư duy](screenshots/v1.0.0/multiple-choice-explanation.webp)
*Hình 4b — Phản hồi ngay sau khi nhấn **Kiểm tra đáp án** và mở gợi ý hướng dẫn từng bước.*

---

## 5. Thực hành SQL trên MySQL 8.4

**Mục đích:** Viết và thực thi truy vấn SQL trực tiếp trên **MySQL 8.4 thật** mà không ảnh hưởng tới bất kỳ cơ sở dữ liệu cá nhân nào trên máy.

**Các bước thao tác:**
1. Mở **Luyện tập → SQL Lab**.
2. Chọn **bộ đề** trong danh sách thả xuống (ví dụ `Đề CK 20242 — DangKyHoc`), có thể lọc theo loại lệnh (`SELECT`, `DDL_DML`, `CONSTRAINT`, `VIEW`, `PROCEDURE`, `TRIGGER`) và chuyển câu bằng **Câu trước** / **Câu sau**.
3. Xem yêu cầu đề bài và mở **Schema Explorer** ở cột trái để kiểm tra tên bảng, cột, khóa chính/ngoại.
4. Nhấn **Khởi tạo sandbox** và chờ nút **Reset dataset** xuất hiện (DB Studio đã cấp riêng một schema sandbox hạn quyền trên MySQL 8.4).
5. Nhập câu lệnh SQL vào **Monaco Editor** ở cột phải, rồi nhấn **Run SQL**.
6. Kiểm tra bảng dữ liệu trả về ở tab **Kết quả MySQL** (số dòng, thời gian thực thi `ms`, thông báo lỗi cú pháp nếu có). Dùng **Reset dataset** bất kỳ lúc nào để khôi phục dữ liệu ban đầu của sandbox.

![Thực hành SQL Lab với câu B.2 DangKyHoc, Monaco Editor và bảng kết quả MySQL 8.4](screenshots/v1.0.0/sql-practice.webp)
*Hình 5 — Chạy truy vấn `SELECT` câu **B.2 (DangKyHoc 20242)** trên MySQL 8.4 sandbox thật, hiển thị đồng thời **Schema Explorer**, **Monaco Editor** và tab **Kết quả MySQL**.*

---

## 6. Chấm bài SQL tự động (Đạt & Chưa đạt)

**Mục đích:** Kiểm chứng câu SQL của bạn qua nhiều bộ dữ liệu test (bao gồm cả trường hợp biên như trùng lớp, phép chia, dữ liệu rỗng) thay vì chỉ nhìn kết quả 1 lần chạy.

**Các bước thao tác:**
1. Sau khi thử truy vấn bằng **Run SQL**, nhấn nút **Chấm bài**.
2. **Khi đạt (`Đạt`):** khung xanh hiển thị số test case đạt (ví dụ `Đạt 2/2 test case · 1/1 điểm`), thời gian thực thi từng test case và đánh dấu câu hỏi đã hoàn thành (`✓`).
3. **Khi chưa đạt (`Chưa chính xác`):** khung đỏ chỉ rõ sự chênh lệch giữa kết quả của bạn và kỳ vọng (ví dụ *thiếu cột*, *sai số dòng*, *sai thứ tự hoặc giá trị*) để bạn tự sửa ngay trong editor và bấm **Chấm bài** lại.
4. **Quản lý khung kết quả chấm bài (cập nhật Hotfix H1):**
   - **Cuộn tự do:** trình soạn thảo **Monaco Editor** giữ nguyên chiều cao đầy đủ sau khi chấm bài; cuộn khung bên phải để xem đồng thời mã SQL, kết quả chấm và bảng kết quả MySQL.
   - **Thu gọn / Mở rộng:** nhấn nút **`Thu gọn`** ở góc phải thanh tiêu đề khung kết quả để rút gọn còn một dòng tóm tắt trạng thái và điểm số; nhấn **`Mở rộng`** để xem lại chi tiết từng test case.
   - **Đóng tạm khung kết quả (`×`):** nhấn nút **`×`** (*Đóng kết quả chấm bài*) để ẩn hoàn toàn khung kết quả và giải phóng toàn bộ chiều cao cho trình soạn thảo SQL. Kết quả chấm gần nhất **vẫn được giữ lại trong phiên làm việc** riêng cho từng câu hỏi.
   - **Mở lại kết quả tức thì:** sau khi đóng, nút **`Xem kết quả chấm bài`** sẽ xuất hiện trên thanh công cụ hành động — nhấn vào để mở lại ngay kết quả gần nhất **mà không cần gửi lại truy vấn chấm bài**. Khi bạn nhấn **Chấm bài** lần mới, khung kết quả sẽ tự động mở rộng để hiển thị phản hồi mới nhất.

![Kết quả chấm bài SQL Đạt 2/2 test case](screenshots/v1.0.0/sql-grading-pass.webp)
*Hình 6a — Truy vấn đúng đạt **2/2 test case (1/1 điểm)** trên cả dữ liệu gốc lẫn bộ kiểm thử trường hợp biên.*

![Kết quả chấm bài SQL Chưa chính xác với truy vấn thiếu JOIN và GROUP BY](screenshots/v1.0.0/sql-grading-fail.webp)
*Hình 6b — Ví dụ truy vấn thiếu `LEFT JOIN` / `GROUP BY` trả về 3 cột thay vì 5 cột: hệ thống báo rõ chênh lệch số cột (`Kỳ vọng 5 cột, nhận được 3 cột`) và lưu vào **Sổ tay lỗi sai**.*

---

## 7. Thi thử bấm giờ & xem báo cáo kết quả

**Mục đích:** Làm quen áp lực thời gian và cấu trúc đề thi thật ở cả 3 hạng mục (**GK2 (Ch.4)**, **CK Lab**, **CK Lý thuyết**).

**Các bước thao tác:**
1. Mở **Thi thử → CK Lý thuyết** (hoặc **GK2 (Ch.4)**, **CK Lab**).
2. Chọn bộ đề mẫu hoặc cấu hình đề tùy chỉnh (số câu, thời gian, chế độ tài liệu), rồi nhấn **Bắt đầu làm bài**.
3. Trong lúc thi:
   - Theo dõi đồng hồ đếm ngược và bảng số câu để nhảy nhanh giữa các câu.
   - Đánh dấu câu chưa chắc chắn để quay lại rà soát trước khi nộp.
   - *(Riêng **Thi thử CK Lab**: bạn có thể xuất bài làm ra tệp `MSSV.sql` hoặc nhập tệp có sẵn, xem trước ánh xạ câu rồi xác nhận.)*
4. Khi hoàn thành, nhấn **Nộp bài**, đọc hộp thoại xác nhận và chọn **Nộp bài ngay**.
5. Xem màn hình **Kết quả thi thử**: điểm số, tỷ lệ đúng, phân tích theo nhóm/chương và rà soát từng câu cùng đáp án tham khảo.

![Giao diện đang làm bài thi thử CK Lý thuyết có đồng hồ và chọn đáp án](screenshots/v1.0.0/mock-exam.webp)
*Hình 7a — Màn hình đang làm bài thi thử **CK Lý thuyết** với đồng hồ đếm ngược, bảng điều hướng câu và các phương án trả lời.*

![Báo cáo kết quả sau khi nộp bài thi thử CK Lý thuyết](screenshots/v1.0.0/mock-exam-results.webp)
*Hình 7b — Báo cáo kết quả sau khi nhấn **Nộp bài ngay**, giúp đánh giá điểm yếu và mở xem lại từng câu.*

---

## 8. Học liệu gốc (56 tài liệu) & cảnh báo đáp án

**Mục đích:** Tra cứu nhanh slide bài giảng, đề thi thật giữa kỳ/cuối kỳ và tài liệu Lab gốc **ngay cả khi không có Internet**, đồng thời bổ sung tài liệu PDF cá nhân nếu muốn.

**Các bước thao tác:**
1. Vào **Cài đặt** và cuộn đến mục **Kho tài liệu DB Studio** (hoặc nhấn trực tiếp link tài liệu gốc gắn trên từng bài học / câu hỏi).
2. Duyệt danh sách **56 học liệu gốc tích hợp sẵn** (`54` PDF + `2` JPG, tổng `141,857,068` bytes — bao gồm `15` slide, `13` đề cuối kỳ, `4` đề giữa kỳ, `9` đề thi SQL Lab, `6` tài liệu hướng dẫn Lab, `4` bài tập thực hành và `5` đề mẫu).
3. Chú ý **nhãn trạng thái đáp án** trên từng tài liệu (`31` tài liệu không kèm đáp án, `7` tài liệu có đáp án, `18` chưa phân loại rõ) — khi đọc đề gốc có ghi chú/đáp án từ cộng đồng hoặc sinh viên, hãy luôn đối chiếu lại với lời giải đã kiểm chứng trong DB Studio.
4. Nhấn **Mở tài liệu** để đọc trực tiếp trong trình xem offline, hoặc nhấn **Nạp thêm tài liệu cá nhân** để thêm PDF riêng (chỉ lưu cục bộ trên máy của bạn).

![Kho tài liệu DB Studio liệt kê 56 tài liệu gốc tích hợp sẵn và nút Mở tài liệu](screenshots/v1.0.0/original-study-materials.webp)
*Hình 8 — **Kho tài liệu DB Studio** trong **Cài đặt** với 56/56 tài liệu gốc sẵn sàng xem offline và tùy chọn nạp thêm tài liệu cá nhân.*

---

## 9. Sổ tay lỗi sai

**Mục đích:** Gom toàn bộ các câu bạn từng làm sai hoặc đánh dấu về một nơi duy nhất để ôn tập có trọng tâm trước ngày thi.

**Các bước thao tác:**
1. Mở **Sổ tay lỗi sai** trên thanh điều hướng bên trái.
2. Lọc theo hạng mục bằng các tab: **Tất cả**, **GK2 Lý thuyết**, **CK Lab SQL**, **CK Lý thuyết**.
3. Xem thẻ lỗi chi tiết: phân loại lỗi (ví dụ *Sai kết quả truy vấn*), số lần sai, bài nộp gần nhất và phản hồi chấm bài.
4. Nhấn nút luyện lại câu hỏi (hoặc **Mở đề gốc**) để sửa dứt điểm lỗi sai; khi làm đúng lại, trạng thái ôn tập sẽ được cập nhật.

![Sổ tay lỗi sai hiển thị danh sách câu làm sai từ CK Lý thuyết và CK Lab SQL](screenshots/v1.0.0/mistake-notebook.webp)
*Hình 9 — **Sổ tay lỗi sai** lưu đầy đủ câu sai của cả **CK Lab SQL** (kèm đoạn truy vấn đã nộp và phản hồi lỗi) lẫn **CK Lý thuyết**.*

---

## 10. SQL Cheat Sheet (Tra cứu nhanh & in A4)

**Mục đích:** Tra cứu cú pháp **MySQL 8.4** cực nhanh trong lúc luyện SQL Lab hoặc in tài liệu tham khảo cho bài thi mở (open-book).

**Các bước thao tác:**
1. Mở **Tra cứu → SQL Cheat Sheet**.
2. Chọn bộ lọc theo **11 nhóm lệnh** (DDL, ràng buộc toàn vẹn, `SELECT`/`JOIN`, hàm tổng hợp, truy vấn con, View, Procedure, Trigger…).
3. Chuyển bố cục xem phù hợp (ví dụ chế độ **2 cột**) và nhấn **In / Xuất PDF A4** nếu muốn xuất bản in.
4. *(Mẹo: vào thêm **Tra cứu → Tài liệu SQL** nếu bạn cần **SQL Quick Reference** chi tiết gồm 38 bài học mẫu.)*

![SQL Cheat Sheet bố cục 2 cột hiển thị cú pháp MySQL 8.4](screenshots/v1.0.0/sql-cheat-sheet.webp)
*Hình 10 — **SQL Cheat Sheet** bố cục 2 cột với nút **In / Xuất PDF A4** và bộ lọc 11 nhóm lệnh MySQL 8.4.*

---

## 11. Lưu tiến độ, sao lưu JSON & học offline

**Mục đích:** Đảm bảo không mất bài làm khi đóng máy, đổi cổng hoặc chuyển sang máy tính khác, và sử dụng ổn định khi mất mạng.

**Các bước thao tác:**
1. Trong quá trình học, tiến độ được tự động lưu vào trình duyệt (IndexedDB `dbstudio_phase1`) và đồng bộ về `<USER_DATA_HOME>/progress/user-progress.json` (kèm tối đa 5 bản sao lưu xoay vòng).
2. Vào **Cài đặt** để kiểm tra **Chẩn đoán hệ thống thực tế** (trạng thái Runner, MySQL 8.4, hồ sơ) và sử dụng **Xuất sao lưu JSON** định kỳ (hoặc trước khi nâng cấp / cài lại máy). Khi cần khôi phục, nhấn **Nhập sao lưu JSON**.
3. **Đóng ứng dụng an toàn:** quay lại cửa sổ terminal launcher và nhấn **`Ctrl+C`**, chờ ứng dụng in thông báo đã dừng sạch trước khi tắt máy.
4. **Mở lại khi không có Internet:** chỉ cần mở lại `START-DB-STUDIO.cmd` (Windows), `START-DB-STUDIO.command` (macOS) hoặc `./START-DB-STUDIO.sh` (Linux). Toàn bộ dữ liệu tiến độ, Sổ tay lỗi sai, SQL Lab (MySQL 8.4) và 56 học liệu gốc hoạt động offline bình thường.
5. **Nâng cấp từ bản `v1.0.0` gốc (cập nhật tại chỗ, không có auto-updater):** (1) xuất sao lưu JSON nếu muốn; (2) đóng bản cũ an toàn bằng **`Ctrl+C`**; (3) tải lại gói đầy đủ qua **cùng link `v1.0.0`** và đối chiếu `SHA256SUMS.txt`; (4) giải nén vào **thư mục ứng dụng mới** *(không xóa `<USER_DATA_HOME>`)*; (5) khởi chạy bằng cùng tài khoản thường và cổng `4273`; (6) xác nhận tiến độ, bài SQL đã lưu và tài liệu PDF cá nhân còn nguyên; (7) giữ tạm thư mục cũ cho đến khi kiểm tra xong. Node.js `24.23.0` và MySQL `8.4.11` hợp lệ được tái sử dụng offline (đã kiểm chứng trên macOS ARM64, Windows x64 và Linux x64, Run `48040986544`); runtime bị hỏng, thiếu hoặc không tương thích có thể cần chạy thiết lập lại.
6. **Không mở 2 launcher trên cùng 1 hồ sơ cùng lúc:** DB Studio khóa hồ sơ cấp kernel để tránh ghi đè dữ liệu. Nếu muốn thử nghiệm riêng, dùng chế độ xem thử `DBSTUDIO_PREVIEW=1` (xem mục FAQ trong [README.md](../README.md#faq--khắc-phục-sự-cố)).

![Màn hình Cài đặt hiển thị chẩn đoán hệ thống thực tế và khu vực sao lưu JSON](screenshots/v1.0.0/progress-tracking.webp)
*Hình 11 — Khu vực **Cài đặt** cung cấp công cụ kiểm tra trạng thái hệ thống cục bộ, cấu hình và sao lưu/khôi phục dữ liệu tiến độ.*

---

## 12. Giao diện chế độ tối (Ivory Dark)

**Mục đích:** Giảm mỏi mắt khi học lý thuyết hoặc viết truy vấn SQL trong môi trường thiếu sáng.

**Các bước thao tác:**
1. Nhấn nút chuyển đổi giao diện (**Ivory Dark** / **Ivory Light**) ở thanh công cụ trên cùng, hoặc chọn trực tiếp trong **Cài đặt**.
2. Cả giao diện ứng dụng lẫn trình soạn thảo **Monaco Editor** đều chuyển đồng bộ sang bảng màu tối độ tương phản cao và tự nhớ tùy chọn cho lần mở sau.

![Giao diện SQL Lab ở chế độ tối Ivory Dark với kết quả đạt 2/2 test case](screenshots/v1.0.0/dark-mode.webp)
*Hình 12 — Chế độ tối **Ivory Dark** trên màn hình **SQL Lab** với kết quả chấm **Đạt 2/2 test case (1/1 điểm)** và bảng dữ liệu MySQL 8.4.*
