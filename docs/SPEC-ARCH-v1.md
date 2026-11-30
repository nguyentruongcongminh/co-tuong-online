# Cờ Tướng Online — Đặc tả + Kiến trúc v1 (CHỜ DUYỆT)
Ngày: 30/11/2026 — Người duyệt: Minh

## 1. Mục tiêu
Web game cờ tướng chơi online nhiều người qua trình duyệt (điện thoại + máy tính đều chơi được, không cần cài app). Mở link là vào sảnh, tạo phòng / vào phòng / xem người khác đánh.

## 2. Tính năng (đúng yêu cầu của Minh + phần tối thiểu để chơi được)
- F1 Sảnh (Lobby): nhập tên hiển thị (khách, không cần đăng ký), thấy danh sách phòng đang mở: tên phòng, chủ phòng, chế độ giờ, số người xem, trạng thái (Đang chờ / Đang đánh).
- F2 Tạo phòng (chủ phòng thiết lập): tên phòng, mật khẩu phòng (tùy chọn, để trống = công khai), quân của chủ (Đỏ / Đen / Ngẫu nhiên), **thiết lập thời gian do chủ phòng đặt**: tổng thời gian mỗi bên (5 / 10 / 15 / 20 / 30 phút hoặc tùy chỉnh), cộng thêm mỗi nước đi (0 / 3 / 5 / 10 giây — Fischer, tùy chọn), thời gian tối đa cho 1 nước (tùy chọn). Cho phép/không cho phép: khán giả, xin đi lại.
- F3 Ngồi chờ & vào phòng: người thứ 2 bấm "Vào bàn" ngồi vào ghế trống; cả 2 bấm "Sẵn sàng" thì ván bắt đầu (chủ phòng bấm "Bắt đầu" khi đủ 2 người). Người đến sau vào vai **khán giả**.
- F4 Xem 2 người đang đánh (khán giả): xem bàn cờ trực tiếp theo thời gian thực, thấy đồng hồ 2 bên, danh sách nước đi, KHÔNG đi được quân; có thể rời phòng / xin vào ghế khi trống. Chat trong phòng (người chơi + khán giả).
- F5 Đánh cờ: luật cờ tướng đầy đủ, server kiểm tra nước đi hợp lệ (không tin client): Tướng, Sĩ, Tượng, Mã (chặn chân mã), Xe, Pháo (ngòi), Tốt (qua sông), hai Tướng không được đối mặt. Chiếu, chiếu bí = thắng; hết đường đi (hết nước hợp lệ) = thua; bắt quân; chống đi lặp chiếu liên tục ở mức cơ bản (lặp 3 lần cùng thế cờ → nhắc/hòa — ghi rõ là mức cơ bản).
- F6 Xin hồi nước / xin đi lại (Undo): người chơi bấm "Xin đi lại" → đối thủ nhận thông báo, Đồng ý / Từ chối trong 15 giây; đồng ý thì lùi 1 nước (nếu đối thủ vừa đi) hoặc 2 nước cho đúng lượt; chủ phòng có thể tắt tính năng này khi tạo phòng. Khán giả không xin được.
- F7 Đồng hồ & hết giờ: đồng hồ chạy phía server (chống gian lận, chống lệch giờ máy khách); hết giờ = thua ván. Mất kết nối: tạm dừng đồng hồ tối đa 60 giây chờ nối lại, quá hạn = xử thua; vào lại đúng phòng bằng phiên cũ thì xem/đánh tiếp được.
- F8 Kết thúc ván: Xin hòa (đối thủ đồng ý mới hòa), Đầu hàng, Hết giờ, Chiếu bí. Hết ván: xem lại các nước đi, nút "Ván mới / Đổi quân", "Rời phòng".
- F9 Phòng bền: phòng tự xóa sau 30 phút không có ai; chủ rời phòng thì ghế chủ chuyển cho người chơi còn lại (khán giả chỉ xem, không kế thừa).

## 3. Tiêu chí nghiệm thu (đo được)
1. 2 trình duyệt khác nhau tạo/vào cùng 1 phòng, đi 1 ván đầy đủ tới chiếu bí — nước đi hiện phía bên kia < 1 giây.
2. Nước đi sai luật bị server từ chối, bàn cờ không đổi ở cả 2 phía.
3. Khán giả thứ 3 vào giữa ván thấy đúng thế cờ hiện tại + đồng hồ đang chạy.
4. Xin đi lại: đối thủ từ chối → không đổi; đồng ý → lùi đúng nước, đúng lượt, đồng hồ khớp.
5. Để hết giờ 1 bên → bên đó thua ngay cả khi client không gửi gì thêm.
6. Ngắt mạng 1 người chơi < 60 giây rồi nối lại → vào tiếp ván đang dở; > 60 giây → xử thua.
7. Phòng có mật khẩu: vào sai mật khẩu không vào được (kể cả xem).
8. Chơi trọn vẹn trên điện thoại Android (màn hình dọc) và PC, không tràn/trắng trang.

## 4. Kiến trúc đề xuất
- **Client:** 1 trang web tĩnh (HTML/CSS/JS thuần, không framework nặng) — bàn cờ vẽ bằng SVG/CSS, chạm/chọn quân + ô đích, highlight nước hợp lệ, âm thanh đi quân (tùy chọn tắt). Chạy tốt trên Samsung Internet/Chrome điện thoại.
- **Server:** Node.js + WebSocket (`ws`) — 1 tiến trình duy nhất giữ trạng thái phòng trong RAM: sảnh, phòng, ghế, khán giả, thế cờ, đồng hồ (tick 250 ms, server là nguồn giờ duy nhất), kiểm tra luật cờ (module luật độc lập, có test riêng). Không cần cơ sở dữ liệu cho v1 (phòng là tạm thời); tên hiển thị theo phiên, mất phiên = mất tên.
- **Giao thức:** JSON qua WebSocket: `create_room, join_room, sit, ready, start, move, undo_request, undo_reply, draw_offer, resign, chat, rematch, state_sync` (đồng bộ toàn bộ thế cờ khi vào/xem/nối lại).
- **Triển khai online:** server Node chạy trên 1 host công khai có HTTPS/WSS. Đề xuất: đóng gói sẵn để deploy Render/Railway (free tier có ngủ — ghi rõ hạn chế) hoặc VPS của Minh nếu có. Bản bàn giao gồm mã nguồn + README chạy local (2 máy cùng Wi-Fi chơi thử qua LAN) + hướng dẫn deploy 1 host công khai. **Link công khai cuối cùng phụ thuộc host Minh chọn / tài khoản của Minh — em không tự đăng ký thay.**
- **Bảo mật v1:** server validate mọi nước đi + quyền theo ghế (khán giả không đi được dù gửi lệnh giả), mật khẩu phòng băm trong RAM, giới hạn tin nhắn/độ dài chat, không lưu dữ liệu cá nhân.

## 5. Điểm cần Minh chốt khi duyệt (mặc định em đề xuất nếu anh không đổi)
- A. Chỉ chơi khách bằng tên hiển thị, KHÔNG tài khoản/xếp hạng ở v1. (Đề xuất: Đúng)
- B. Host công khai: em làm sẵn bản deploy Render (miễn phí, lần đầu mở chờ ~30–50 giây đánh thức) + chạy LAN tại nhà ngay được. Nếu anh có VPS thì chỉ em, em viết hướng dẫn riêng. (Đề xuất: Render + LAN)
- C. Có chat trong phòng ở v1. (Đề xuất: Có, dạng text đơn giản)

## 6. Ngoài phạm vi v1
Đăng ký tài khoản, Elo/xếp hạng, xem lại ván cũ sau khi phòng đóng, AI/máy đánh, giải đấu, chống cờ lặp nâng cao theo luật thi đấu quốc tế đầy đủ.
