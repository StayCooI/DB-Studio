# DB Studio — Ôn thi Cơ sở dữ liệu (IT3090 / IT3290E · HUST)

Ứng dụng web tĩnh (chạy 100% cục bộ trên trình duyệt, lưu trữ bằng IndexedDB, không cần backend hay AI API) phục vụ ôn thi **Giữa kỳ 2 (Chương 4)** môn Cơ sở dữ liệu.

## Khởi chạy nhanh để ôn thi

Yêu cầu: **Node.js** (v20+ / v24) và **npm**.

```bash
# 1. Cài dependencies (nếu chưa cài)
npm install

# 2. Chạy ứng dụng chế độ phát triển
npm run dev
```

Hoặc build bản tĩnh và mở xem trước:

```bash
npm run build
npm run preview
```

Sau đó mở URL local hiển thị trên terminal (mặc định `http://localhost:5173` với `npm run dev` hoặc `http://localhost:4173` với `npm run preview`).

## Tính năng chính (GK2 Chương 4)

- **Lộ trình 7 ngày GK2** (`/`) với mốc ngày thi cấu hình được và tiến độ tính từ hoạt động học thật.
- **Luyện tập 81 câu hỏi đã xác minh** (`#/practice`) kèm bộ lọc đa chiều (theo đề gốc, chủ đề, dạng bài, độ khó, nguồn, trạng thái), form nhập liệu chuyên biệt, chấm tự động bằng **FD Engine**, hỗ trợ câu phụ thuộc Q3.2 → Q3.3 và câu tự luận đối chiếu rubric.
- **Thư viện kiến thức Chương 4** (`#/library`) gồm 19 bài học đối chiếu slide & công cụ tương tác (Bao đóng, Khóa ứng viên, Phủ tối thiểu, Dạng chuẩn, Thuật toán 5 Chase).
- **Thi thử GK2** (`#/mock-exam`) với đồng hồ đếm ngược theo deadline (giữ nguyên khi tải lại trình duyệt), ẩn gợi ý/kiến thức/công cụ giải, snapshot kết quả và thang điểm trung thực theo đề gốc.
- **Sổ tay lỗi sai** (`#/mistakes`) tự động ghi nhận lỗi toán học (không ghi lỗi cú pháp), giữ lịch sử và hỗ trợ ghi chú ôn lại.

## Kiểm thử & Xác minh

```bash
npm run typecheck
npm run lint
npm test
npm run build
```
