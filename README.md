# K.Dịch

Dịch video sang phụ đề tiếng Việt và dịch truyện tranh bằng AI, chạy hoàn toàn trên trình duyệt (iPhone Safari).

- Trang: https://yosimura99.github.io/k-dich/
- Nhận link qua `?url=` hoặc `#url=` (phím tắt Share trên iOS).
- AI: Gemini (mặc định, có bản miễn phí) / OpenAI / xAI Grok / dịch vụ tương thích OpenAI. Khoá API chỉ lưu trong localStorage.
- Video: tikwm (TikTok), cobalt (Facebook & các trang khác), Telegram công khai, hoặc chọn file → tách âm thanh → AI nghe + dịch → SRT/VTT.
- Truyện: lấy HTML qua proxy CORS, tìm ảnh, AI trả khung chữ + bản dịch, vẽ đè lên canvas.
- Test: `node tools/test.js` (cần Chrome).
