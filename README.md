# NhungMonitor Web

Trang web đọc dữ liệu xe STM32 qua **BLE** (Web Bluetooth) hoặc **USB–UART** (Web Serial).
Firmware nằm ở repo/dự án riêng `NhungProject` (thư viện `src/telemetry/universal_telemetry.h`).

- Tự nhận diện firmware: đầu trang hiện **"Đang chạy: <tên file>.cpp"**, tên firmware, phiên bản, env, baud.
- Dashboard, biểu đồ, Raw log (tìm, lọc, xuất TXT/CSV/JSON), Firmware Inspector, panel riêng theo firmware.
- Đổi firmware trên xe: **không cần sửa trang web**.
- Trang chính (`index.html` → `xem_xe.html`): giao diện "Lái xe và xem cảm biến" quen thuộc, **chỉ đọc** (chỉ gửi `$LINK,BLE` cho `test_static_route` khi nối BLE và `$ZERO` cho `dieu_khien_web`; nút "Đưa vị trí về START" với firmware khác chỉ đặt lại trên web), thêm dải "Đang chạy: <file>.cpp" và số liệu mọi firmware. Mã vào trang: **2712** (khoá đơn giản, không phải bảo mật). Trang khác: `xe_live.html` (phân tích lộ trình), `universal_monitor.html`, `dieu_khien.html` (lái tay).

## Dùng trên Mac (không cần mạng)
```bash
/bin/sh MO_WEB_MAC.command
```
Chrome mở `http://127.0.0.1:8765/universal_monitor.html`. Nhập mã, bấm **Kết nối BLE**, chọn module xe.
Giữ Terminal mở trong lúc dùng; bấm Ctrl+C để tắt.

## Đưa lên mạng (một link, máy nào cũng mở được)
Cần https để Chrome cho dùng Bluetooth.
- **Netlify:** kéo thả cả thư mục repo vào https://app.netlify.com/drop.
- **GitHub Pages:** push repo lên GitHub → Settings → Pages → Branch `main` / root.

Trang `index.html` tự chuyển sang `universal_monitor.html`.

## File
| File | Vai trò |
|---|---|
| `universal_monitor.html`, `ut_monitor.js` | Giao diện, màn hình mã |
| `ut_protocol.js` | Phân tích giao thức UT1 và các dòng log cũ |
| `ut_transport.js` | Kết nối BLE / Serial, tự nối lại |
| `ut_sim.js` | Dữ liệu mô phỏng (nút Mô phỏng, kiểm thử) |
| `test_ut_protocol.js` | Kiểm thử: `node test_ut_protocol.js` |
| `xe_live.html`, `sa_ban.html`, `dieu_khien.html` + `route_link.js`, `uart.js`, `sim.js`, `xe_mau.js`, `vendor/` | Trang chuyên sâu cũ (panel riêng có link tới) |

Yêu cầu trình duyệt: Google Chrome hoặc Edge trên máy tính. Safari và Firefox không có Web Bluetooth.
Module Bluetooth Classic SPP (không có GATT) cần ghép đôi trong hệ điều hành rồi dùng **Kết nối Serial**.
Mọi firmware chạy UART **38400 baud**.

## Giao thức
Chi tiết ở `docs/UNIVERSAL_TELEMETRY.md` của dự án firmware. Tóm tắt các dòng xe gửi:
`#HELLO`/`#ID`, `#META`, `#D,t,seq,K=V,...`, `#STATUS`, `#EVT`, `#LOG`, có checksum `*CK`.
