# Cloudflare WARP LuCI

[Tiếng Việt](README_VI.md) · [WARP project](../../net/warp/README.md)

`luci-app-warp` and `luci-i18n-warp-vi` have independent package revisions. The current UI and translation source is 0.2.2-r3 and requires the WARP backend 0.2.2-r2 or later. The backend need not be rebuilt for a UI-only correction.

## UI behavior

- Status cards inherit the active LuCI theme, including after a live theme switch or status refresh.
- Status fields and Device Profiles actions wrap on narrow screens; long interface names, addresses and error text remain visible.
- Account Plan and Connection Mode are distinct. Vietnamese strings use the same LuCI translation context as the view and protocol.
- Device Profiles actions and network settings retain their existing RPC behavior.

## Developer verification

From the repository root, run:

```sh
python -m unittest discover -s tests/warp
node tests/warp/test_status_ui_browser.cjs
```

The browser regression requires Playwright and Chromium on the development host, not on the router. It exercises the production status view with mocked LuCI/RPC in light and dark themes at mobile and desktop widths. The fixture does not replace testing the installed package in an OpenWrt VM: verify Status > Cloudflare WARP, both tabs, the active theme, and refresh behavior using the actual router interface.
