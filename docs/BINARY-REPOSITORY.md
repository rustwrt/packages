# RustWRT Binary Package Repository

RustWRT distributes prebuilt OpenWrt packages; it does not build or fork firmware.

## Support policy

- OpenWrt/ImmortalWrt 25.x with APK: use the signed `apk-25` feed.
- KWRT or another verified 25.x OPKG firmware: use the signed `ipk-25` feed.
- OpenWrt 24.x is not published or supported by this repository.
- Detect the actual package manager; never assume a major version alone guarantees APK compatibility.
- Each release, target/subtarget, architecture, libc and ABI combination must be validated before publication.
- Kernel modules require exact kernel ABI and firmware build compatibility; do not offer generic kmods.
- Unknown combinations fail closed, with a clear diagnostic.

## Logical artifact layout (published externally)

`<channel>/<release>/<target>/<subtarget>/<architecture>/<package-manager>/`

APK and IPK feeds are published side by side with separate native indexes: `packages.adb` for APK and `Packages.gz` for OPKG/IPK, each with its own signatures. Signing private keys stay outside Git; only public verification keys may be published.

## Workflow

1. Discover supported SDK/toolchain and target matrix.
2. Build packages with matching SDK and dependency ABI.
3. Test package metadata, dependency resolution and installation in representative OpenWrt images.
4. Generate and sign repository indexes.
5. Publish artifacts atomically to immutable release paths.
6. Update signed channel pointers only after validation.

The installer must identify `/etc/openwrt_release`, `opkg`/`apk`, architecture, target and existing trusted keys before selecting a feed. Do not add a feed if validation fails.

## Repository roles

Public package sources live in `net/`, `luci/` and `utils/`. Local-only development trees under `development/` are not published from this repository. `repository/config` stores policy; `scripts/compatibility` detects targets; `ci/` handles native builds, index/sign/publish; `tests/ci/` validates CI and feed handling.

## Keys and release metadata / Khóa và metadata phát hành

- Public verification keys only. Verify fingerprints before trusting a feed. Never commit private keys.
- Publish generated indexes and manifests as verified release assets or CI artifacts, not source files.
- Chỉ lưu khóa xác minh công khai. Kiểm tra fingerprint trước khi tin cậy feed. Không commit khóa riêng tư.
- Phát hành index và manifest tự động dưới dạng asset đã xác minh hoặc artifact CI, không lưu trong mã nguồn.

The build and publication jobs create the required output directories in their temporary workspaces; there is no need to keep empty keys or metadata directories in Git. See [CI/CD](CI-CD.md).
