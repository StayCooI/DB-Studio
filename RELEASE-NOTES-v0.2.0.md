# DB Studio v0.2.0 — Final Lab Edition

**Trạng thái:** Release candidate, chờ Lead Reviewer và Product Owner duyệt.

## Có gì mới

- Hoàn thiện SQL Lab cuối kỳ: 23 bộ đề/tập bài tập, 276 câu verified (267 câu có bộ test chấm SQL tự động — trong đó 4 câu kèm sơ đồ ER cần tự đánh giá phần sơ đồ khi thi thử — và 9 câu Self-Check), 38 bài học SQL và Open-book Guide cho toàn bộ 276 câu verified.
- SQL Runner dùng MySQL 8.4.11 sandbox riêng cho thực hành và Mock Exam; nhập/xuất `MSSV.sql`, chấm câu và báo cáo thi thử toàn đề.
- Thêm Quick Reference 7 trang và Open-book Handbook 25 trang.
- Giữ nguyên nội dung ôn GK2 Edition; tiến độ lưu ở trình duyệt.
- Bản RC macOS ARM64 chạy frontend production tĩnh, không yêu cầu source development/Vite dev server.

## Hardening RC macOS ARM64

- Kiểm tra ba cổng loopback và khóa đồng thời trước khi khởi động. Launcher chỉ dừng các dịch vụ con do phiên của nó tạo. Readiness được xác nhận qua IPC sau khi dịch vụ bind cổng.
- Bootstrap quản trị tắt TCP, dùng Unix socket riêng và đối chiếu PID, thư mục dữ liệu chuẩn hóa và UUID MySQL. Runner xác minh phiên MySQL qua CA riêng và truy vấn định danh trước khi chạy hoặc dọn sandbox.
- Nâng KaTeX lên 0.18.2. Monaco dùng bản ESM với DOMPurify 3.4.18. Gói chỉ cài các dependency Node cần cho SQL Runner, cùng mã trình duyệt đã build và notice đi kèm.
- `npm audit --omit=dev` báo 0 mục. Báo cáo cũ có 3 mục nhưng gồm 2 advisory: KaTeX mức thấp và DOMPurify mức vừa, với đường dẫn phụ thuộc qua Monaco được npm tính thêm một mục. [KaTeX](https://github.com/advisories/GHSA-238p-pmpm-9mq7), [DOMPurify](https://github.com/advisories/GHSA-qm7q-q8h9-jg8q).
- Bản RC cuối đã bao gồm bản vá đồng bộ mô tả và cảnh báo giới hạn chấm tự động (Level 2 patch ở `README.md` và `server/src/http/app.ts`).

## Windows x64 RC

- Thêm ZIP riêng và `START-DB-STUDIO.cmd` cho Node.js 24 x64 và MySQL Community Server 8.4.11 x64. Gói tái sử dụng frontend production, bộ dữ liệu SQL, Runner, bộ chấm và chính sách SQL.
- Bootstrap tệp `--init-file` chỉ chạy trên datadir mới do launcher khởi tạo. Instance khóa tài khoản root mặc định và dùng tài khoản riêng có quyền `SHUTDOWN` để dừng sạch. Runner dùng CA của instance, UUID, datadir và định danh tiến trình.
- ACL NTFS, mutex Windows và Job Object bảo vệ dữ liệu và tiến trình của phiên. Windows x64 chưa chạy smoke test với MySQL thật. Xem checklist trong `README-RELEASE.md`.

## Giới hạn đã biết

- Một câu `lab2-b-2` đang pending, không vào ngân hàng đề chính thức.
- Có dataset synthetic; một số khóa ngoại trong dữ liệu nguồn không nhất quán. Một số dataset full chủ ý giữ dữ liệu nguồn và bỏ FK lệch để có thể khởi tạo.
- 9 câu Self-Check và phần sơ đồ ER của 4 câu hỗn hợp (mixed) cần người học tự đánh giá; chấm độc lập từng câu chưa mô phỏng đầy đủ phụ thuộc giữa các câu.
- Mock Exam chạy cục bộ, không có giám sát/chống gian lận. Chấm thi cần trình duyệt hỗ trợ Web Locks.
- SQL Runner cần MySQL Community Server 8.4.11 cài riêng. Dừng/khởi động lại Runner hoặc MySQL có thể kết thúc sandbox thực hành hiện thời.
- Tiến độ web dùng IndexedDB theo browser origin. Đổi host/port tạo kho trình duyệt khác; chưa có công cụ chuyển dữ liệu tự động từ v0.1.0.
- RC macOS ARM64 đã chạy trên máy phát triển. Hỗ trợ Windows x64 chưa được xác nhận qua kiểm thử runtime trên máy Windows thật; macOS Intel chưa được đóng gói hoặc hỗ trợ.
- Tài liệu này không phải tài liệu chính thức của trường và không cam kết bộ đề trùng với kỳ thi sắp tới.

## Quyền phân phối

RC kèm Quick Reference và Open-book Handbook do dự án biên soạn. Quyền phân phối các tài liệu học tập/đề thi nguồn chưa được xác nhận với chủ sở hữu; không đưa các PDF nguồn trong `materials/` vào gói. Product Owner cần quyết định việc phân phối hai PDF đính kèm và xác nhận quyền với bất kỳ nguồn nào muốn bổ sung.

Danh sách nguồn Lab cần Product Owner rà quyền nếu muốn phát hành nội dung trích xuất/đối chiếu công khai (tất cả hiện không nằm trong ZIP):

- Đề cuối kỳ thực hành: `Database - thi thực hành kì 20202.pdf`, `Database - thi thực hành kì 20211.pdf`, `Database - thi thực hành kì 20212.pdf`, `Database - thi thực hành kì 20242.pdf`, `Database - thi thực hành kì 20252.pdf`, `Exam_Grade_easy.pdf`.
- Đề giữa kỳ Lab: `Database Lab - giữa kì 20252.pdf`, `Database Lab - giữa kì 20261.pdf`.
- Hướng dẫn: `Huongdanthuchanh_So1.pdf`, `Huongdanthuchanh_So2.pdf`, `Huongdanthuchanh_So3.pdf`.
- Bài tập trên lớp: `Baitapthuchanh_So1 (1).pdf`, `Baitapthuchanh_So1.pdf`, `Baitapthuchanh_So2.pdf`, `Baitapthuchanh_So3.pdf`, `Baitapthuchanh_So4.pdf`, `CSDL lab02 (1).pdf`, `CSDL lab03 (1).pdf`.
- Slide Lab: `IT3090_Lab2 (1).pdf`, `IT3090_Lab3 (1).pdf`, `IT3090_Lab4.pdf`.
- Tài liệu dataset: `QLBongDa.pdf`, `QLDA.pdf`, `QLKhachHang.pdf`, `QLPhiCo.pdf`; backup SQL Server `QuanLyBongDa.bak` cũng không được phân phối.

Danh mục thư viện và font nằm trong `THIRD-PARTY-NOTICES.txt`. Văn bản giấy phép đi kèm trong `licenses/` và cây dependency của Runner. MySQL không được bundle. MySQL Community Server là prerequisite tải/cài riêng, nên điều kiện phân phối runtime MySQL không áp dụng cho artifact này; người dùng cần tuân thủ điều khoản Oracle/MySQL khi cài riêng.
