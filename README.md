# Cờ Tướng Online — nhiều người chơi

Web game cờ tướng online: tạo phòng, ngồi chờ, người khác vào đánh hoặc **vào xem trực tiếp**, xin đi lại (đối thủ đồng ý mới được), chủ phòng tự đặt thời gian mỗi ván. Chơi trên trình duyệt điện thoại và máy tính, không cần cài app.

## Chạy thử tại nhà (LAN)
1. Cài Node.js 18+ (https://nodejs.org).
2. Trong thư mục này: `npm install` rồi `npm start`.
3. Mở trên máy chạy server: http://localhost:8080
4. Máy/điện thoại khác cùng Wi-Fi: mở `http://<IP-LAN-của-máy-server>:8080` (xem IP bằng `ipconfig` trên Windows / `ifconfig` trên Mac-Linux). Nếu không vào được, kiểm tra tường lửa Windows: cho phép Node.js qua mạng Private.

## Đưa lên internet (Render, miễn phí)
1. Đưa thư mục này lên 1 repo GitHub.
2. Vào https://render.com → New → Web Service → chọn repo.
3. Render tự đọc file `render.yaml` kèm theo (build: `npm install`, start: `npm start`). Chọn gói Free.
4. Xong sẽ có link dạng `https://co-tuong-online.onrender.com` — gửi link cho bạn bè là chơi được từ bất cứ đâu.
   Lưu ý gói Free: server ngủ sau ~15 phút không ai dùng, lần mở đầu chờ ~30–50 giây để đánh thức.

## Cách chơi
- Nhập tên → **Tạo phòng**: đặt tên phòng, mật khẩu (nếu muốn riêng tư), quân của bạn, **thời gian mỗi bên + cộng thêm mỗi nước + giới hạn 1 nước**, cho/không cho đi lại và khán giả.
- Gửi mã phòng (hoặc link) cho bạn: bạn vào sảnh, bấm **Vào bàn** ở đúng phòng, bấm **Sẵn sàng**; chủ phòng bấm **Bắt đầu ván**.
- Người vào sau khi đã đủ 2 người sẽ là **khán giả**: xem trực tiếp, chat được, không đi quân được. Có ghế trống thì bấm "Ngồi vào ghế trống".
- Trong ván: **Xin đi lại** (đối thủ đồng ý trong 15 giây mới lùi nước), **Xin hòa**, **Đầu hàng**. Hết giờ = thua. Mất mạng: đồng hồ tạm dừng tối đa 60 giây, mở lại đúng trình duyệt cũ là vào tiếp ván.
- Hết ván: **Xin ván mới (đổi quân)** — đối thủ đồng ý thì đánh lại, đổi màu quân.

## Luật & kỹ thuật
- Server kiểm tra mọi nước đi theo luật cờ tướng đầy đủ (chặn chân mã, pháo cần ngòi, tượng không qua sông, sĩ/tướng trong cung, hai tướng không đối mặt, không được đi vào thế tự chiếu). Chiếu bí hoặc hết nước đi = thua. Thế cờ lặp 3 lần: server nhắc hai bên nên hòa (mức cơ bản, chưa áp luật thi đấu quốc tế đầy đủ).
- Đồng hồ chạy và tính ở server, chống gian lận giờ ở máy khách.
- Kiểm thử: `node test-rules.js` (luật, 17 assertions) và `node test-integration.js` (cần server chạy ở cổng 18080: `PORT=18080 node server.js` ở cửa sổ khác) — 32 checks: tạo/vào phòng, khán giả, nước sai luật bị chặn, bảo vệ lượt/quân cờ, xin đi lại đồng ý/từ chối, mật khẩu phòng, hết giờ 1 nước, mất mạng–nối lại, heartbeat ping/pong.

## Giới hạn bản v1
- Chơi khách bằng tên hiển thị, chưa có tài khoản/xếp hạng/lưu ván sau khi phòng đóng.
- Phòng giữ trong RAM của server: server khởi động lại thì các phòng đang mở mất.
- Chưa có AI đánh máy, chưa có giải đấu.
