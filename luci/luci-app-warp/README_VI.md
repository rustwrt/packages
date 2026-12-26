# Cloudflare WARP LuCI

[English](README.md) · [Dự án WARP](../../net/warp/README_VI.md)

`luci-app-warp` và `luci-i18n-warp-vi` có revision độc lập. Mã nguồn giao diện và bản dịch hiện tại là 0.2.2-r3, yêu cầu backend WARP 0.2.2-r2 trở lên. Không cần build lại backend khi chỉ sửa UI.

## Giao diện

- Thẻ Status kế thừa theme LuCI đang dùng, kể cả khi đổi theme hoặc tự cập nhật trạng thái.
- Các trường Status và thao tác Device Profiles tự xuống dòng trên màn hình hẹp; tên Interface, địa chỉ và thông báo lỗi dài vẫn hiển thị được.
- Account Plan và Connection Mode là hai thông tin độc lập. Chuỗi tiếng Việt dùng cùng ngữ cảnh bản dịch LuCI với view và protocol.
- Thao tác Device Profiles và cấu hình mạng giữ nguyên hành vi RPC hiện có.

## Kiểm thử phát triển

Chạy từ thư mục gốc repository:

```sh
python -m unittest discover -s tests/warp
node tests/warp/test_status_ui_browser.cjs
```

Kiểm thử trình duyệt cần Playwright và Chromium trên máy phát triển, không cần cài trên router. Kiểm thử dùng view Status thực tế với LuCI/RPC giả lập, theme sáng/tối và kích thước mobile/desktop. Kết quả giả lập không thay thế việc kiểm thử gói đã cài trên VM OpenWrt: kiểm tra Status > Cloudflare WARP, cả hai tab, theme và cơ chế cập nhật trong giao diện router thực tế.
