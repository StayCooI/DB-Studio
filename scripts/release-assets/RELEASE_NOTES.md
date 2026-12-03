# DB Studio — GK2 Edition v0.1.0 (Release Notes)

Ngày phát hành: 2026-12-03

## Phạm vi phiên bản này

Phiên bản **v0.1.0 (GK2 Edition)** là bản phát hành đầu tiên phục vụ ôn thi **Giữa kỳ 2 môn Cơ sở dữ liệu (IT3090 / IT3290E — HUST)**, chạy hoàn toàn cục bộ và ngoại tuyến trên Windows, macOS và Linux mà không cần cài Node.js, npm, Git, Python hay MySQL.

### Tính năng bao gồm
- **Lộ trình ôn tập 7 ngày GK2**: Theo dõi tiến độ thực tế theo bài học đã đọc, câu hỏi đã làm đúng/tự đối chiếu, đề thi thử đã nộp và cấu hình mốc ngày thi.
- **Ngân hàng 91 câu hỏi Chương 4 đã xác minh**: Bộ lọc đa chiều theo đề gốc, chủ đề, dạng bài, độ khó, nguồn và trạng thái; công cụ nhập liệu chuyên biệt (bao đóng, khóa ứng viên, TN/TĐ/TG, phủ tối thiểu, bảng Chase $a_j / b_{ij}$, phân rã) chấm tự động bằng **FD Engine**; hỗ trợ câu phụ thuộc Q3.2 → Q3.3 và gợi ý 3 mức.
- **19 bài kiến thức Chương 4**: Nội dung chuẩn hóa đối chiếu slide, công thức KaTeX và công cụ tương tác thử nghiệm trực tiếp.
- **Thi thử GK2**: Bộ đếm thời gian theo deadline bền vững (tải lại trang không reset giờ), khóa điều hướng trong khi thi, ẩn gợi ý và thang điểm trung thực theo đề gốc.
- **Sổ tay lỗi sai**: Tự động ghi nhận lỗi toán học (không ghi lỗi cú pháp), lưu lịch sử các lần làm sai và ghi chú ôn lại.
- **Cheat Sheet khổ A4**: Tóm tắt công thức nhanh, hỗ trợ chế độ in / xuất PDF A4.
- **Lưu trữ bền vững trên máy (`node:sqlite`)**: Lưu tiến độ tách biệt khỏi thư mục ứng dụng, đồng bộ an toàn giữa các trình duyệt trên cùng máy, hỗ trợ xuất/nhập bản sao lưu `.dbstudio` và tự động chuyển đổi từ IndexedDB cũ.
- **Kiểm tra cập nhật**: Hỗ trợ kiểm tra phiên bản mới từ GitHub Releases (thủ công trong Cài đặt hoặc tùy chọn tối đa 1 lần/ngày).

### Chưa bao gồm trong v0.1.0
- **SQL Lab (MySQL 8.4)** và chấm bài thực hành SQL tự động (sẽ phát hành ở phiên bản sau; dữ liệu nháp SQL cũ nếu có vẫn được bảo toàn).
- **Ngân hàng và bài học Cuối kỳ Lý thuyết (Chương 1–3, 5–6)** đầy đủ.
