# RustWRT signing ownership

`rustwrt/packages` builds and publishes only verified package binaries plus one
authoritative `package-feed.json`. The manifest contains SHA-256 digests,
package metadata, and the embedded incremental `build_state`.

The stable release inventory is intentionally limited to:

- `package-feed.json`
- `*.ipk`
- `*.apk`

`rustwrt/packages` does not generate or sign `Packages`, `Packages.gz`,
`Packages.sig`, `packages.adb`, checksum lists, or repository keys.

`rustwrt/rustwrt-site` is the only RustWRT feed-signing authority. It audits
the exact upstream package bytes and compatibility metadata before generating
and signing the final OPKG and APK repository indexes.

An APK package's embedded signature is part of the package produced by its SDK.
Do not strip, repackage, or replace it. Repository index signing remains a
separate responsibility of `rustwrt-site`.
