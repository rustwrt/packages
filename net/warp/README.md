# Cloudflare WARP

[Tiếng Việt](README_VI.md) · [RustWRT packages](../../README.md)

WARP integrates Cloudflare WARP with the native OpenWrt WireGuard stack and LuCI.

## Packages

- `warp`: registration and session backend.
- `luci-app-warp`: Network > Interfaces protocol and Status > Cloudflare WARP.
- `luci-i18n-warp-vi`: Vietnamese translation.

The current source version for these three packages is **0.2.1-r1**. The package build targets are OpenWrt 24.x (IPK) and 25.x (APK); this does not guarantee that every firmware or architecture has been tested.

## Device profiles

- Register a new device or select an existing profile. Cloudflare issues the device ID and access token.
- The default device name is the router hostname. The default device model is the local operating system and version, such as `OpenWrt 25.12.7`; both can be customized at registration. Existing models change only through the explicit Edit model action.
- Leave the License key empty for a Cloudflare-issued key, or enter an existing valid license. The key appears after a successful connection when available.
- Account Plan reports the Cloudflare account type at connection. Connection Mode reports the actual recent connection trace. These are independent; a WARP+ flag does not establish WARP+ traffic.
- Device Profiles supports individual and bulk JSON backup, import, and Cloudflare-verified device deletion. Backups contain sensitive access tokens: keep them private. Import validates each device identity against Cloudflare and never creates a new registration; the bulk limit is 16 profiles and 24 KiB.
- Multiple interfaces can select one profile, but simultaneous tunnels can affect each other's connectivity.

Use Save & Apply for interface settings. Package installation does not restart networking automatically.
