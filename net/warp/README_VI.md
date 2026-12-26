# Cloudflare WARP

[English](README.md) · [RustWRT packages](../../README_VI.md)

WARP tích hợp Cloudflare WARP với WireGuard gốc của OpenWrt và LuCI.

## Gói phần mềm

- `warp`: backend đăng ký và quản lý Session.
- `luci-app-warp`: giao thức tại Network > Interfaces và Status > Cloudflare WARP.
- `luci-i18n-warp-vi`: bản dịch tiếng Việt.

Phiên bản mã nguồn hiện tại của ba gói là **0.2.2-r2**. Mục tiêu build là OpenWrt 25.x (cả IPK và APK gốc); không đồng nghĩa với việc đã kiểm thử mọi firmware hoặc kiến trúc.

## Device Profiles

- Đăng ký thiết bị mới hoặc chọn profile hiện có. Cloudflare cấp Device ID và access token.
- Tên thiết bị mặc định là hostname của router. Model mặc định là hệ điều hành và phiên bản đang dùng, ví dụ `OpenWrt 25.12.7`; có thể tùy chỉnh cả hai khi đăng ký. Model hiện có chỉ thay đổi qua thao tác Edit model rõ ràng.
- Bỏ trống License key để dùng key do Cloudflare cấp, hoặc nhập license hợp lệ hiện có. License của thiết bị hiện có được đọc trực tiếp từ Cloudflare khi cần, không lưu trong Device profile hoặc bản sao lưu. License tùy chỉnh của Interface vẫn được giữ nguyên.
- Account Plan phản ánh loại tài khoản Cloudflare lúc kết nối. Connection Mode phản ánh trace kết nối thực tế gần đây. Hai thông tin độc lập; cờ WARP+ không chứng minh Traffic WARP+.
- Device Profiles hỗ trợ sao lưu JSON riêng lẻ hoặc toàn bộ, nhập profile, và xóa thiết bị sau khi xác minh trên Cloudflare. Bản sao lưu chứa access token nhạy cảm, cần lưu kín. Import xác minh danh tính từng thiết bị với Cloudflare và không tạo đăng ký mới; giới hạn 16 profile và 24 KiB.
- Nhiều Interface có thể chọn cùng một profile, nhưng các tunnel đồng thời có thể ảnh hưởng đến kết nối của nhau.

Dùng Save & Apply để lưu cấu hình Interface. Quá trình cài gói không tự khởi động lại hệ thống mạng.

Sau khi cài hoặc nâng cấp một trong hai gói WARP, hook post-install kiểm tra đăng ký LuCI RPC. Backend cũng khắc phục RPC bị thiếu khi LuCI được nâng cấp trước. Nếu không thể hoàn tất kiểm tra RPC, hệ thống hiển thị cảnh báo và không tự khởi động lại mạng.
