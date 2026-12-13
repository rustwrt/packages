# SponsorBlockTV for OpenWrt

RustWRT SponsorBlockTV is a standalone package with a native ucode runtime and a Rust Chromecast bridge.

Attribution: this work originated from iSponsorBlockTV by dmunozv04, upstream commit 6a73a2d9e590f0cc7684036ca8fbf26812ceca0a (2.11.0), https://github.com/dmunozv04/iSponsorBlockTV. The OpenWrt edition is distributed under GPL-3.0-or-later. See LICENSE.md. Vendored dependencies retain their separate licenses and provenance.

The upstream iSponsorBlockTV repository is not downloaded or required to build or run this package. The Cast bridge is built from the local rust/ source tree. Cargo.lock fixes its Rust dependencies; each crate retains its own license. The implementation draws on the Cast V2 protocol and the MDX behavior documented by PyChromecast, with protocol and implementation references recorded in rust/SOURCES.md when present.

PyChromecast, Casttube and the private Python Protobuf payload are no longer installed by this recipe. Release 0.2.0-dev also replaces the watch-page HTTPS helper with ucode; Python is no longer a router runtime dependency. Development and payload validation scripts still use a host Python interpreter.

The application-private `sponsorblocktv_uclient.so` embeds a minimal OpenWrt uclient source snapshot at commit 88ae8f208dd313f69e268234f7db55956aef1cb9, with bounded response-header handling and native read/cleanup fixes. These source files retain their ISC licenses and original copyright notices. See native/README.md and its provenance records for source hashes and changes. The module uses the system libubox, libucode and libustream TLS backend; it does not install a replacement global libuclient.
