# SponsorBlockTV for OpenWrt

RustWRT SponsorBlockTV is a standalone package with a native ucode runtime and a Rust Chromecast bridge.

Attribution: this work originated from iSponsorBlockTV by dmunozv04, upstream commit 6a73a2d9e590f0cc7684036ca8fbf26812ceca0a (2.11.0), https://github.com/dmunozv04/iSponsorBlockTV. The OpenWrt edition is distributed under GPL-3.0-or-later. See LICENSE.md. Vendored dependencies retain their separate licenses and provenance.

The upstream iSponsorBlockTV repository is not downloaded or required to build or run this package. The Rust engine and Cast bridge are maintained and built separately at https://github.com/rustwrt/sponsorblocktv-core; the backend only installs verified release assets. The implementation draws on Cast V2 and MDX behavior documented by PyChromecast. Upstream code and dependencies retain their respective licenses.

PyChromecast, Casttube and the private Python Protobuf payload are no longer installed by this recipe. Release 0.2.0-dev also replaces the watch-page HTTPS helper with ucode; Python is no longer a router runtime dependency. Development and payload validation scripts still use a host Python interpreter.


The legacy watch-page helper uses the system curl executable. The external Core is built and distributed separately; the backend does not ship native binaries.
