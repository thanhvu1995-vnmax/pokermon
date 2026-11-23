# ♠️ POkermon - Web Game Mô Phỏng Poker Texas Hold'em 2D

Một ứng dụng web game chuyên nghiệp mô phỏng trò chơi **Poker Texas Hold'em** với giao diện đồ họa 2D sinh động, đầy đủ các tính năng: **Trang Đăng Nhập**, **Sảnh Chờ (Lobby)** và **Bàn Chơi 2D (Felt Table)**.

---

## 🌟 Tính Năng Nổi Bật

### 1. 🔐 Trang Đăng Nhập & Hồ Sơ (Login View)
- Tùy chọn đặt tên người chơi hoặc nhấn **⚡ Chơi Nhanh Dưới Dạng Khách**.
- Bộ sưu tập **8 Avatar độc đáo**: Cao Bồi 🤠, Đế Vương 👑, Ninja 🥷, Pháp Sư 🧙‍♂️, Hồ Ly 🦊, Cyborg 🤖, Sư Tử 🦁, Mèo Thần Tài 🐱.
- Tặng ngay **$10,000 chips khởi nghiệp** khi tham gia.
- Lưu trữ trạng thái và thành tích bằng `localStorage`.

### 2. 🏛️ Sảnh Chờ (Lobby View)
- **Thông tin người chơi:** Hiển thị số dư chips, avatar, tỷ lệ thắng, pot lớn nhất từng thắng, và bộ bài tốt nhất đạt được.
- **Danh sách bàn chơi phong phú:**
  - 🟢 **Bàn Tân Thủ (Novice):** Blinds $10 / $20, Min Buy-in $500.
  - 🔵 **Sòng Bạc Las Vegas:** Blinds $50 / $100, Min Buy-in $2,000 (Phổ biến nhất).
  - 🟣 **Đại Lộ Macau High Roller:** Blinds $200 / $400, Min Buy-in $10,000.
  - 🟡 **Đấu Trường POkermon Masters:** Blinds $500 / $1,000, Min Buy-in $25,000.
- **Tính năng Chơi Nhanh (Quick Play):** Tự động đưa người chơi vào bàn phù hợp với số chip hiện có.
- **Tạo Bàn Riêng (Custom Table):** Tự do cấu hình tên bàn, mức blind và số lượng người chơi AI.
- **Vòng quay may mắn / Nhận thưởng hàng ngày:** Tặng thêm chips miễn phí mỗi ngày.
- **Bảng Xếp Hạng Cao Thủ (Leaderboard):** Vinh danh các tay chơi poker hàng đầu.

### 3. 🎲 Bàn Chơi Mô Phỏng 2D (Texas Hold'em 2D Table)
- **Thiết kế bàn nỉ Oval chân thực:** Viền gỗ cao cấp, đệm da, khay chip của Dealer, logo ánh kim chìm trên mặt nỉ.
- **Bố trí 6 vị trí ngồi chuẩn:**
  - Vị trí của người chơi nằm ngay trung tâm bên dưới, bài hiển thị rõ nét.
  - 5 đối thủ AI mô phỏng với các phong cách chơi khác nhau.
- **Hệ thống AI Bots đa dạng tính cách:**
  - *Anh Ba Sài Gòn:* Chắc chắn, chỉ cược khi có bài mạnh.
  - *Johnny Hổ Báo:* Thích tố cược (raise) và bluff ép đối thủ bỏ bài.
  - *Nữ Hoàng Poker:* Tính toán xác suất Pot Odds và vòng bài.
  - *Gà Mờ May Mắn:* Thích xem bài đến cùng, bất ngờ lật ngược thế cờ.
  - *Cao Thủ Ẩn Danh:* Điềm tĩnh, tấn công bất ngờ ở vòng River.
- **Động cơ luật Texas Hold'em chuẩn quốc tế:**
  - Đầy đủ các vòng cược: **Pre-Flop**, **Flop (3 lá)**, **Turn (1 lá)**, **River (1 lá)** và **Showdown**.
  - Tính toán **Main Pot** và **Side Pot** chính xác khi có người chơi All-in.
  - Nhận diện đầy đủ 10 cấp độ bài poker:
    1. Thùng phá sảnh Hoàng gia (Royal Flush)
    2. Thùng phá sảnh (Straight Flush)
    3. Tứ quý (Four of a Kind)
    4. Cù lũ (Full House)
    5. Thùng (Flush)
    6. Sảnh (Straight) - *hỗ trợ cả sảnh nhỏ A-2-3-4-5 (Wheel)*
    7. Sám cô (Three of a Kind)
    8. Hai đôi (Two Pair)
    9. Một đôi (One Pair)
    10. Mậu thầu (High Card)
- **Bộ điều khiển hành động mượt mà:**
  - Nút **Bỏ bài (Fold)**, **Xem bài (Check) / Theo bài (Call)**, **Tố cược (Raise)**.
  - Thanh trượt cược linh hoạt kèm các nút cược nhanh: **Min**, **1/2 Pot**, **Pot**, **All-in**.
  - Tự động hóa: **Check / Fold**, **Call Any**.
  - Phím tắt bàn phím: `F` (Fold), `C` (Check/Call), `R` (Raise).
- **Trợ lý gợi ý bài thời gian thực (Hand Helper):** Hiển thị ngay bộ bài hiện tại của người chơi giúp người mới dễ dàng nhận biết cơ hội.
- **Âm thanh Web Audio API độc quyền:** Giả lập âm thanh chia bài, tiếng chip va chạm, tiếng gõ bàn check, tiếng swoosh bỏ bài và nhạc chuông chiến thắng (không phụ thuộc vào file MP3 bên ngoài, tải 0ms, không lo lỗi 404).
- **Nhật ký diễn biến ván bài (Action Log):** Theo dõi từng nước đi của mọi người chơi theo thời gian thực.
- **Đổi tốc độ chơi (1x / 2x):** Tăng tốc ván bài theo ý muốn.

---

## 🚀 Hướng Dẫn Cài Đặt & Khởi Chạy

Ứng dụng được viết theo chuẩn **ES Modules & Web Standards**, không cần build phức tạp và chạy cực nhẹ.

### Cách 1: Chạy với Node.js (Khuyên dùng)
Mở terminal trong thư mục dự án:
```bash
node server.js
```
Hoặc:
```bash
npm start
```
Sau đó mở trình duyệt và truy cập: **`http://localhost:3000`**

### Cách 2: Mở trực tiếp
Bạn cũng có thể mở trực tiếp file `index.html` bằng Live Server trên VS Code hoặc bất kỳ HTTP server tĩnh nào.

---

## 📂 Cấu Trúc Mã Nguồn

```
POkermon/
├── index.html                   # Giao diện chính của ứng dụng
├── server.js                    # Web server Node.js siêu nhẹ (không phụ thuộc thư viện ngoài)
├── package.json                 # Thông tin dự án và scripts
├── css/
│   ├── style.css                # Thiết kế hệ thống, Login, Lobby & Layout
│   └── poker-table.css          # Đồ họa bàn nỉ 2D, ghế người chơi, lá bài & hiệu ứng
├── js/
│   ├── app.js                   # Điều phối toàn bộ ứng dụng và chuyển đổi màn hình
│   ├── audio.js                 # Bộ tổng hợp âm thanh Web Audio API
│   ├── poker-engine/
│   │   ├── cards.js             # Bộ bài 52 lá, xáo bài Fisher-Yates
│   │   ├── evaluator.js         # Thuật toán đánh giá bài 7 lá Texas Hold'em chuẩn
│   │   ├── pot.js               # Quản lý Main Pot và Side Pot khi All-in
│   │   ├── bot.js               # Trí tuệ nhân tạo (AI Bot) với 5 phong cách
│   │   └── game.js              # State Machine điều khiển luật chơi Texas Hold'em
│   └── views/
│       ├── auth.js              # Quản lý tài khoản, lưu trữ LocalStorage
│       ├── lobby.js             # Dữ liệu phòng chơi và bảng xếp hạng
│       └── table-ui.js          # Vẽ bàn chơi 2D, hoạt ảnh lật bài và tương tác
└── README.md                    # Tài liệu hướng dẫn sử dụng
```
