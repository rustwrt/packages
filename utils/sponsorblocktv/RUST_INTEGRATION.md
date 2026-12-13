# SponsorBlockTV Rust integration

The Rust Lounge engine handles playback state, ad detection, mute and skip.
The separate Rust Cast bridge provides discovery and pairing support. UCI,
LuCI, procd and the existing ucode helpers remain part of the package.

## Runtime dependencies

The bridge uses OpenSSL for Cast TLS and `mdns-sd` for discovery. PyChromecast,
Zeroconf, Requests, Casttube and the private Python Protobuf payload are not
installed by this recipe. Release 0.2.0-r1 also replaces `sponsorblocktv-watch-page`
with a ucode supervisor and worker. **Python is no longer a router runtime
dependency.** Python remains a host development/build-test tool.

The core package is now CPU-specific. LuCI and its private Vietnamese catalog
remain architecture-all. Release 0.2.0-r1 of the UI requires at least 0.2.0-r1 of the core.
The target package manager resolves `+libopenssl` to the applicable OpenSSL ABI
package; the 24.10 local assemblers use `libopenssl3` and `libgcc1`
explicitly, matching the SDK-generated control file. The private HTTP module
also links libucode and libubox; the 24.10 ABI package names are
`libucode20230711` and `libubox20240329`.

## Watch-page helper

The public command remains `sponsorblocktv-watch-page VIDEO_ID OUTPUT_PATH`.
It writes a nonempty HTTP 200 body to the existing private temporary-directory
contract; channel extraction and cache behavior in `sponsorblock.uc` are kept.
It accepts only an 11-character YouTube ID and a root-owned mode-0700
`/tmp/sbtv-channel-<32 hex>/` parent. The output leaf is created exclusively at
mode 0600, existing files/symlinks are refused, and partial output is removed on
failure under the private-directory policy. Exit codes remain 0 (success),
1 (fetch/write failure), 2 (invalid arguments/path), and 124 (hard timeout).

The worker verifies the HTTPS peer and hostname against the system CA bundle,
does not follow redirects, streams a maximum of 2 MiB, and uses a 5-second
network deadline. A separate ucode supervisor enforces a 6-second process
limit, including a resolver blocked in synchronous DNS.

The private transport defers the GET until the TLS connection has passed
certificate and hostname verification. This avoids an older ustream backend's
ordering where a buffered request could be transmitted before its asynchronous
hostname error reached the application. This module exposes only the bodyless
GET needed by the watch-page worker; the shared system uclient keeps its own API.

OpenWrt 24.10's uclient may stall on a single header longer than its read
buffer. `native/` contains a minimal ISC-licensed source snapshot and bounded
header parsing fixes, compiled as
`/usr/lib/sponsorblocktv/sponsorblocktv_uclient.so`. It accepts at most 64 KiB
of response headers and caps each native read at 4096 bytes. Its embedded
uclient symbols are private. It neither links nor replaces global libuclient;
other ucode HTTP helpers continue to use the system uclient.

The worker uses the already installed `/lib/libustream-ssl.so` TLS backend,
and fails closed if that backend is
unavailable. The package does not force a switch between OpenSSL, mbedTLS and
wolfSSL variants. The LuCI dependency check now verifies private-module/TLS
initialization without contacting a server. See `native/README.md` for source
provenance, the cap definition and native regression details.

## SDK build

Use the normal OpenWrt packages feed (which supplies `lang/rust`) and add this
checkout as a `src-link` feed. The recipe uses `rust/host`, `RUST_ARCH_DEPENDS`
and the official `rust-package.mk` Cargo helper. Cargo.lock is retained. It also
builds the private C HTTP module with the target C compiler, using libucode,
libubox and the ustream-ssl development header. The
target OpenSSL include and library paths are explicit, preventing host OpenSSL
from being selected during cross-compilation.

From `development/sponsorblocktv/`:

```sh
OPENWRT_DIR=/path/to/matching-sdk scripts/build-openwrt.sh
```

The first Rust package in a clean SDK may build a host Rust toolchain. Ensure
the feed's Rust compiler can build the locked dependencies; the host integration
is tested with Rust 1.94.1. The recipe copies only Cargo metadata, license and
`src/` into its Rust build directory, copies the separate native source tree,
and installs both Cargo binaries at their public CLI paths.

## Recorded SDK setup

The earlier x86/64 trial used the official OpenWrt **24.10.5 x86/64 SDK**,
GCC 13.3.0 and its musl toolchain. That SDK archive SHA256 is
`d3e8ea62fc1c12f93a9c808c2ef4c01b6e149ee240bcd5a74d15bebcbc385bdd`.
The normal packages feed is pinned to the SDK's
`953b6d47b4e9f0ad3c39547c6d3f9a828f10e206` revision.

To keep this focused trial bounded, an official upstream Rust **1.94.1** host
compiler and matching `x86_64-unknown-linux-musl` standard library are supplied
through `PATH`. The SDK's `rust/host` source bootstrap is not exercised. Target
OpenSSL 3.0.18 is built by the official SDK package recipe, with optional engine
packages disabled. The core's own Makefile then runs the real `rust-package.mk`
Cargo helper and OpenWrt package assembly. This validates the native recipe path
with an external host Rust toolchain, not a complete clean SDK dependency build.

The direct package invocations used for this validation are:

```sh
make -C "$SDK/package/feeds/base/openssl" -j4 TOPDIR="$SDK" PKG_JOBS=-j4 \
  CONFIG_PACKAGE_libopenssl-afalg= CONFIG_PACKAGE_libopenssl-devcrypto= \
  CONFIG_PACKAGE_libopenssl-padlock= CONFIG_OPENSSL_ENGINE= compile V=s

CARGO_NET_OFFLINE=true make -C "$CHECKOUT/utils/sponsorblocktv" -j4 \
  TOPDIR="$SDK" CARGO_HOME="$CARGO_CACHE" CONFIG_AUTOREMOVE= \
  TAR="$SDK/staging_dir/host/bin/tar --owner=0 --group=0" compile V=s
```

The sandbox's default tar/fakeroot combination emitted some archive members
with the build user's UID/GID. Final assembly explicitly selects the SDK tar
with `--owner=0 --group=0` through the supported `TAR` input to `ipkg-build`.
The same override is used for the two LuCI recipes, and every outer/control/data
archive member is checked for UID/GID 0:0. This is archive metadata normalization
for these root-owned packages; no payload, package hook or compiler output is
rewritten after SDK assembly.

`CARGO_CACHE` contains the dependencies already fetched for the exact Cargo.lock.
These direct targets assume their real build dependencies have been prepared;
normal release builds should use the outer package target shown above so that
OpenWrt manages its complete dependency graph.

The MT7621 trial uses the official 24.10.5 ramips/mt7621 SDK and its
`mipsel_24kc` musl toolchain. Its Rust build uses the official matching nightly
compiler and rust-src from 2026-01-16, with
`CARGO_PKG_ARGS='--locked -Zbuild-std=std,panic_abort,panic_unwind'` supplied
to the same recipe. This supplies the target standard library from source
rather than assuming a prebuilt MIPS Rust standard library. Native C code uses
the SDK's MIPS32r2/soft-float ABI. QEMU user-mode checks validate those binaries
in a sandbox; they do not replace tests on an MT7621 router or attached TV.

The package version is `0.2.0-r1`. The package
release suffix is intentionally empty, and all three package recipes use the
same version and matching dependency floors. The MT7621 delivery consists of
`sponsorblocktv_0.2.0-r1_mipsel_24kc.ipk`,
`luci-app-sponsorblocktv_0.2.0-r1_all.ipk`, and
`luci-i18n-sponsorblocktv-vi_0.2.0-r1_all.ipk`.

## Local package assembly

The local Python packaging helpers are development tools, not cross-compilers.
They require an explicitly supplied bridge, private HTTP module and architecture:

```sh
python3 scripts/build-local-ipk.py /path/to/output \
  --bridge /path/to/target/sponsorblocktv-cast-bridge \
  --watch-module /path/to/target/sponsorblocktv_uclient.so --arch x86_64

python3 scripts/build-24-feed.py "$SDK" "$OUTPUT" \
  --bridge /path/to/target/sponsorblocktv-cast-bridge \
  --watch-module /path/to/target/sponsorblocktv_uclient.so --arch x86_64 --no-deploy
```

Both verify ELF machine/class/endianness, the bridge's dynamic musl interpreter,
and the shared module's musl/libubox/libucode dependencies. They reject
architecture-all, a glibc host build and a missing native input. This is an
input sanity check, not proof of target ABI/runtime compatibility; use the SDK
recipe for production and verify the result on the target. `--ui-only` remains
available without either native input. These two assemblers target OpenWrt
24.10's ABI package names; other releases should use their matching SDK recipe.

## Validation scope

Host Rust tests use local TLS receivers and fixtures; they do not prove YouTube
firmware compatibility. The sandbox can compile mDNS but cannot enumerate
network interfaces for a real multicast scan. Runtime tests on a LAN and TV,
and SDK validation for each intended CPU/ABI, remain required before publishing.
This change does not install anything on a router or update the published feed.
