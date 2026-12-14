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
remain architecture-all. Release 0.2.0-r2 of the UI requires at least 0.2.0-r2 of the core.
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
header parsing fixes, compiled below
`/usr/lib/sponsorblocktv/abi/<abi>/sponsorblocktv_uclient.so`. A runtime probe
selects the compatible module and exposes it at the legacy private module path.
It accepts at most 64 KiB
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

Release `0.2.0-r2` is built only by GitHub Actions with the exact SDK selected
for each discovered package architecture. OpenWrt and ImmortalWrt 24.10 produce
IPKs; their 25.12 tracks produce APKs. LuCI and translation packages remain
`all`/`noarch` while the core is architecture-specific.

The private HTTP module is installed under an SDK-specific directory in
`/usr/lib/sponsorblocktv/abi/`. The release verifier may combine several IPK
modules only when every other payload byte is identical and dependency changes
are limited to compatible libubox/libucode alternatives. The runtime selector
loads each candidate with the installed ucode runtime and links only a module
that passes the probe. Any other ABI or payload difference keeps packages split.

See [`docs/CI-CD.md`](../../docs/CI-CD.md) for SDK discovery, incremental fingerprints, feed signing,
stable publication and rollback policy. Production packages are never assembled
on a maintainer workstation.

## Validation scope

Host Rust tests use local TLS receivers and fixtures; they do not prove YouTube
firmware compatibility. CI verifies package metadata, payload paths, architecture,
checksums, dependency closure, signatures and repository fetch behavior. Runtime
tests on a LAN and TV remain a separate acceptance step for behavior that cannot
be exercised on a GitHub runner.
