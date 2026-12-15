# KhiDot Dub Studio

Ứng dụng desktop Windows để dịch và lồng tiếng video. Phiên bản hiện tại là demo chạy trên Windows x64.

## Chạy source

Cần cài Node.js 20 trở lên. Trong PowerShell, mở thư mục dự án và chạy:

```powershell
npm install
npm run start
```

Các model cục bộ được tải chủ động tại mục **Model & giọng đọc** trước khi chạy video. Có thể chọn Whisper Tiny, Base hoặc Small, tải riêng từng model, hoặc tải bộ cơ bản cùng lúc. App không tự tải model khi bạn bắt đầu xử lý. File model được lưu trong hồ sơ người dùng Windows để dùng lại.

## Build app chạy trực tiếp

```powershell
npm run dist
```

File chạy được tạo tại `dist/win-unpacked/KhiDot Dub Studio.exe`. Đây là bản unpacked chạy trực tiếp, không phải installer.

**Lưu ý bảo mật cho bản build hiện tại** — EXE khởi chạy qua một launcher nhỏ, truyền cờ tắt Chromium sandbox và tắt tăng tốc GPU cho Electron để mở được ổn định trên máy hiện tại. Tắt sandbox làm giảm khả năng cô lập nội dung trong cửa sổ app. Chỉ mở video và nội dung tin cậy. Khi phân phối sang máy khác, cần kiểm tra lại cách khởi chạy và đánh giá lại việc bật sandbox.

## Luồng xử lý

1. Chọn video trên máy hoặc URL trỏ trực tiếp tới file video.
2. Tách audio và nhận diện lời nói bằng Whisper cục bộ.
3. Phân đoạn người nói bằng mô hình cục bộ.
4. Dịch transcript bằng ShopDonk API, model `gpt-6-luna`.
5. Tạo voice-over và xuất MP4 có phụ đề đốt vào video; file SRT và các file trung gian được giữ trong thư mục job.

Chỉ bước dịch transcript gọi API. API key nhập trong phần Cài đặt và được mã hóa bằng `safeStorage` của Electron trên Windows; key không được lưu trong source. Nếu muốn hạn chế chi phí, chỉ chạy quy trình khi cần dịch. Video và audio không được gửi lên API.

Với bản dịch tiếng Việt, app dùng Piper offline và có thể gán giọng khác nhau cho từng người nói. Với ngôn ngữ khác, app dùng giọng đọc offline đã cài trong Windows. Whisper, diarization, Piper và FFmpeg không cần API key.

## Các khu vực trong app

- **Lồng tiếng video** — chọn nguồn, ngôn ngữ, số speaker, tốc độ và mức nhạc nền, xem transcript và chạy toàn bộ quy trình.
- **Model & giọng đọc** — tải/chọn model Whisper, tải model phân biệt speaker và tách giọng khỏi nhạc, nghe thử 65 giọng Piper VIVOS, chọn tự ghép giọng theo âm vực hoặc dùng một giọng cố định.
- **Phụ đề** — chỉnh font, cỡ chữ, màu, in đậm, viền, bóng, nền, căn lề và vị trí, xem trước trên khung hình video.
- **Cài đặt** — đổi theme, màu nhấn, mật độ giao diện, thư mục xuất và API key.

## Điều chỉnh và xem trước

- Tốc độ giọng lồng tiếng.
- Cỡ chữ, font, màu chữ, in đậm, màu/độ dày viền, bóng, nền, căn ngang và vị trí phụ đề.
- Vị trí phụ đề bằng lựa chọn mép trên/giữa/dưới, thanh khoảng cách hoặc kéo dòng mẫu trong khung xem trước.
- Khung xem trước lấy một hình từ video nguồn để xem kiểu chữ và vị trí.
- Theme sáng/tối, màu nhấn và mật độ giao diện được lưu tự động.
- Có thể bật chế độ rà soát để sửa bản dịch, mốc thời gian và người nói trước khi app tạo giọng. Mặc định app tiếp tục chạy tự động sau khi dịch.
- Thư mục xuất mặc định là `E:\SatoSolution\khidot-studio\Videos\KhiDot Dub Studio`; có thể đổi trong app.

## Ghi chú model giọng tiếng Việt

Voice Piper VIVOS đang dùng cho kiểm thử cá nhân. [Model card](https://huggingface.co/rhasspy/piper-voices/blob/main/vi/vi_VN/vivos/x_low/MODEL_CARD) ghi giấy phép model là MIT và dữ liệu huấn luyện VIVOS là CC BY-NC-SA 4.0. App tải voice vào hồ sơ Windows của người dùng, không đóng gói weights vào file `.exe`. Trước khi phân phối weights hoặc dùng cho sản phẩm thương mại, cần chọn voice có quyền sử dụng phù hợp và rà lại điều khoản model.

## Giới hạn hiện tại

- Chỉ nhận URL tải trực tiếp file video; trang YouTube, TikTok và trang nền tảng khác chưa hỗ trợ.
- Giọng tiếng Việt đa người nói có chất lượng thấp hơn model đơn giọng chất lượng cao.
- Khi app tắt tiếng gốc trong khoảng có lời thoại, nhạc hoặc hiệu ứng âm thanh trùng với lời thoại cũng bị tắt. Âm thanh gốc ngoài khoảng thoại được giữ ở mức nền.
- Nếu mô hình nhận diện người nói không tải được hoặc gặp lỗi, app tiếp tục với một giọng dự phòng.

## Thư mục xuất

Mỗi tác vụ tạo một thư mục `job-*` bên trong thư mục xuất đã chọn. Thư mục này chứa audio đã tách, transcript, voice-over, phụ đề SRT và video MP4 hoàn chỉnh. `Videos/`, file build và dependency cục bộ được loại khỏi Git bằng `.gitignore`.
