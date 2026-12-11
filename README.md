# KhiDot Dub Studio

Ứng dụng desktop Windows để dịch và lồng tiếng video. Phiên bản hiện tại là demo chạy trên Windows x64.

## Chạy source

Cần cài Node.js 20 trở lên. Trong PowerShell, mở thư mục dự án và chạy:

```powershell
npm install
npm run start
```

Lần đầu sử dụng, app cần kết nối Internet để tải các mô hình Whisper, nhận diện người nói và giọng Piper. Các mô hình được lưu trong hồ sơ người dùng Windows để dùng lại ở những lần sau. Nhận diện, phân biệt người nói, tổng hợp giọng và xử lý video chạy cục bộ.

## Build app chạy trực tiếp

```powershell
npm run dist
```

File chạy được tạo tại `dist/win-unpacked/KhiDot Dub Studio.exe`. Đây là bản unpacked chạy trực tiếp, không phải installer.

## Luồng xử lý

1. Chọn video trên máy hoặc URL trỏ trực tiếp tới file video.
2. Tách audio và nhận diện lời nói bằng Whisper cục bộ.
3. Phân đoạn người nói bằng mô hình cục bộ.
4. Dịch transcript bằng ShopDonk API, model `gpt-6-luna`.
5. Tạo voice-over và xuất MP4 có phụ đề đốt vào video; file SRT và các file trung gian được giữ trong thư mục job.

Chỉ bước dịch transcript gọi API. API key nhập trong phần Cài đặt và được mã hóa bằng `safeStorage` của Electron trên Windows; key không được lưu trong source. Nếu muốn hạn chế chi phí, chỉ chạy quy trình khi cần dịch. Video và audio không được gửi lên API.

Với bản dịch tiếng Việt, app dùng Piper offline và có thể gán giọng khác nhau cho từng người nói. Với ngôn ngữ khác, app dùng giọng đọc offline đã cài trong Windows. Whisper, diarization, Piper và FFmpeg không cần API key.

## Điều chỉnh và xem trước

- Tốc độ giọng lồng tiếng.
- Cỡ chữ và màu chữ phụ đề.
- Vị trí dọc bằng thanh phần trăm hoặc kéo dòng mẫu lên/xuống trên khung xem trước.
- Khung xem trước lấy một hình từ video nguồn để xem kiểu chữ và vị trí.
- Thư mục xuất mặc định là `E:\SatoSolution\khidot-studio\Videos\KhiDot Dub Studio`; có thể đổi trong app.

## Giới hạn hiện tại

- Chỉ nhận URL tải trực tiếp file video; trang YouTube, TikTok và trang nền tảng khác chưa hỗ trợ.
- Giọng tiếng Việt đa người nói có chất lượng thấp hơn model đơn giọng chất lượng cao.
- Khi app tắt tiếng gốc trong khoảng có lời thoại, nhạc hoặc hiệu ứng âm thanh trùng với lời thoại cũng bị tắt. Âm thanh gốc ngoài khoảng thoại được giữ ở mức nền.
- Nếu mô hình nhận diện người nói không tải được hoặc gặp lỗi, app tiếp tục với một giọng dự phòng.

## Thư mục xuất

Mỗi tác vụ tạo một thư mục `job-*` bên trong thư mục xuất đã chọn. Thư mục này chứa audio đã tách, transcript, voice-over, phụ đề SRT và video MP4 hoàn chỉnh. `Videos/`, file build và dependency cục bộ được loại khỏi Git bằng `.gitignore`.
