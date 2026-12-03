# DB Studio — GK2 Edition (v0.1.0) · Hướng dẫn sử dụng

Ứng dụng ôn thi **Giữa kỳ 2 môn Cơ sở dữ liệu (IT3090 / IT3290E — HUST)**, chạy **100% cục bộ trên máy tính**, không cần Internet khi học và không yêu cầu cài thêm Node.js, npm, Git, Python hay MySQL.

---

## 1. Chọn đúng tệp tải về theo máy tính của bạn

| Hệ điều hành & CPU | Tệp cần tải |
|---|---|
| **Windows 10 / 11 (64-bit phổ thông)** | `DB-Studio-v0.1.0-windows-x64.zip` |
| **macOS Apple Silicon (M1 / M2 / M3 / M4)** | `DB-Studio-v0.1.0-macos-arm64.zip` |
| **macOS chip Intel** | `DB-Studio-v0.1.0-macos-x64.zip` |
| **Linux (64-bit x86_64)** | `DB-Studio-v0.1.0-linux-x64.zip` |

> **Mẹo kiểm tra chip trên macOS:** Bấm biểu tượng quả táo () góc trên bên trái → **About This Mac**. Nếu dòng *Chip* ghi `Apple M1/M2/M3/M4` thì chọn `macos-arm64`; nếu dòng *Processor* ghi `Intel` thì chọn `macos-x64`.

---

## 2. Xác minh tệp tải về (Khuyến nghị)

Vì phiên bản v0.1.0 chưa được ký số (code-sign / notarize), bạn nên:
1. Chỉ tải tệp từ đúng trang phát hành chính thức do giảng viên hoặc tác giả cung cấp.
2. Kiểm tra mã **SHA-256** của tệp `.zip` khớp với tệp `SHA256SUMS.txt` đi kèm:
   - **Windows (PowerShell):** `Get-FileHash .\DB-Studio-v0.1.0-windows-x64.zip -Algorithm SHA256`
   - **macOS (Terminal):** `shasum -a 256 DB-Studio-v0.1.0-macos-arm64.zip`
   - **Linux (Terminal):** `sha256sum DB-Studio-v0.1.0-linux-x64.zip`

---

## 3. Giải nén đúng cách

- **Bắt buộc giải nén toàn bộ tệp `.zip` ra một thư mục thật** trên máy (ví dụ: Desktop, Documents hoặc thư mục học tập).
- **Không** bấm chạy trực tiếp khi đang mở xem bên trong tệp `.zip`.
- Ứng dụng hỗ trợ bình thường đường dẫn thư mục có dấu cách hoặc tiếng Việt.

---

## 4. Mở và đóng ứng dụng

### Cách mở
- **Windows:** Mở thư mục vừa giải nén → nhấp đúp **`Start-DB-Studio.bat`**.
  - *Lưu ý SmartScreen:* Nếu Windows Defender SmartScreen hiện cảnh báo *"Windows protected your PC"* do tệp chưa có chữ ký số thương mại, **không** cần tắt Windows Defender hay tắt SmartScreen toàn hệ thống. Sau khi đã đối chiếu đúng SHA-256 ở mục 2, bấm **More info** → **Run anyway**.
- **macOS:** Mở thư mục vừa giải nén → nhấp đúp **`Start-DB-Studio.command`**.
  - *Lưu ý Gatekeeper:* Do bản phát hành chưa được Apple notarize, nếu macOS báo không mở được từ nhà phát triển chưa xác định: **không** tắt Gatekeeper toàn máy. Hãy giữ phím `Control` (hoặc chuột phải) vào `Start-DB-Studio.command` → chọn **Open** (hoặc vào **System Settings → Privacy & Security → Open Anyway**). Nếu macOS hỏi xác nhận với `runtime/node`, mở **Privacy & Security → Allow Anyway** sau khi đã kiểm tra SHA-256.
- **Linux:** Mở Terminal tại thư mục vừa giải nén và chạy:
  ```sh
  ./Start-DB-Studio.sh
  ```
  *(Nếu thiếu quyền thực thi: `chmod +x Start-DB-Studio.sh runtime/node && ./Start-DB-Studio.sh`.)*

Khi khởi động thành công, trình duyệt mặc định sẽ tự mở địa chỉ:
`http://localhost:5173`

> **Lưu ý:** Hãy giữ cửa sổ Terminal / Command Prompt mở trong suốt quá trình học để tiến độ được lưu tự động.

### Cách đóng an toàn
- Quay lại cửa sổ Terminal / Command Prompt đang chạy DB Studio → nhấn **`Ctrl + C`** hoặc đóng cửa sổ đó.
- Dữ liệu học tập đã được ghi an toàn vào cơ sở dữ liệu SQLite trên máy.

---

## 5. Tiến độ học tập được lưu ở đâu?

Dữ liệu học tập **không nằm trong thư mục giải nén** và **không đồng bộ lên đám mây (không có Cloud Sync)**. Dữ liệu nằm cố định theo tài khoản hệ điều hành của bạn tại:

- **macOS:** `~/Library/Application Support/DBStudio/`
- **Windows:** `%LOCALAPPDATA%\DBStudio\`
- **Linux:** `$XDG_DATA_HOME/DBStudio/` (mặc định `~/.local/share/DBStudio/`)

Bên trong gồm:
- `learning-data.sqlite`: toàn bộ bài nháp, tiến độ bài học, bài thi thử, sổ tay lỗi sai và cài đặt.
- `backups/`: các bản sao lưu tự động trước mỗi lần cập nhật schema, đặt lại hoặc nhập sao lưu thay thế.

> **Quan trọng:** Khi bạn xóa thư mục giải nén của DB Studio, **tiến độ học tập vẫn còn nguyên**.

---

## 6. Cập nhật lên phiên bản mới

1. Tải tệp `.zip` phiên bản mới và giải nén vào **một thư mục khác**.
2. **Đóng** phiên bản DB Studio cũ đang chạy (nếu đang mở).
3. Mở tệp khởi chạy (`Start-DB-Studio.*`) trong thư mục bản mới.
4. Tiến độ học tập cũ tự động xuất hiện lại. Sau đó bạn có thể xóa thư mục bản cũ an toàn.

---

## 7. Đổi trình duyệt & Dành cho người dùng bản cũ

- **Đổi trình duyệt:** Bạn có thể mở `http://localhost:5173` bằng bất kỳ trình duyệt nào trên cùng máy tính và cùng tài khoản người dùng (Chrome, Edge, Firefox, Safari); tất cả đều dùng chung kho `learning-data.sqlite`.
- **Nếu bạn từng học trên phiên bản cũ trước đây** (bản web tĩnh cũ chỉ lưu trong trình duyệt bằng IndexedDB): hãy mở phiên bản mới này **bằng đúng trình duyệt cũ đó** tại `http://localhost:5173` ít nhất **1 lần** để hệ thống tự động chuyển toàn bộ tiến độ cũ vào kho dùng chung trên máy.

---

## 8. Sao lưu và chuyển tiến độ sang máy tính khác

1. Trên máy cũ: vào mục **Cài đặt → Dữ liệu học tập → Xuất bản sao lưu (.dbstudio)**.
2. Chép tệp `.dbstudio` vừa tải về sang máy mới (USB, email cá nhân, v.v.).
3. Trên máy mới: mở DB Studio → **Cài đặt → Nhập bản sao lưu (.dbstudio)** → chọn tệp và chọn chế độ **Gộp an toàn** (hoặc **Thay thế toàn bộ**).

---

## 9. Xử lý lỗi thường gặp

### Lỗi chiếm cổng (`5173` hoặc `3101`)
DB Studio sử dụng cố định `http://localhost:5173` và `127.0.0.1:3101` để đảm bảo trình duyệt luôn giữ đúng vùng lưu trữ và không ghi đè dữ liệu.
- Nếu màn hình báo **DB Studio khác đang chạy sẵn**: bạn chỉ cần mở `http://localhost:5173` để học tiếp, hoặc đóng cửa sổ DB Studio cũ trước khi mở bản mới.
- Nếu màn hình báo **ứng dụng khác đang dùng cổng 5173 hoặc 3101**: hãy đóng ứng dụng đó (ví dụ Vite dev server, tool khác đang chạy ở cổng 5173/3101) rồi mở lại DB Studio.

### Lỗi khởi động do tệp khóa tiến trình (`service.lock.json`)
Nếu lần chạy trước bị tắt đột ngột, DB Studio sẽ tự thu hồi khóa cũ an toàn khi khởi động lại. Nếu tệp khóa bị hỏng và ứng dụng từ chối ghi để bảo vệ dữ liệu, hãy chắc chắn không còn cửa sổ DB Studio nào đang chạy, sau đó kiểm tra thư mục dữ liệu ở mục 5.

### Lỗi thiếu quyền thực thi trên macOS / Linux
Không chạy bằng `sudo` / quyền `root`. Nếu chạy từ Terminal báo *Permission denied*, cấp quyền cho tệp trong thư mục vừa giải nén:
```sh
chmod +x Start-DB-Studio.command runtime/node   # macOS
chmod +x Start-DB-Studio.sh runtime/node        # Linux
```
