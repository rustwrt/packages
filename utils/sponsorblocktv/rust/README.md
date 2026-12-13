# SponsorBlockTV Rust engine and Cast bridge

This crate supplies the compiled `/usr/sbin/sponsorblocktv-cast-bridge` used by
SponsorBlockTV's existing ucode discovery and pairing paths. It keeps the six
command shapes and JSON fields expected by ucode/LuCI. The crate also builds `sponsorblocktv-engine` for Lounge playback and ad handling.
SSDP/DIAL, UCI storage, LuCI and procd remain in the existing integration.

The Cast bridge does not require Python. Since package release 0.2.0-r1, the
independent `sponsorblocktv-watch-page` fallback also runs in ucode with a
private native HTTP module. The installed SponsorBlockTV package therefore
has no Python runtime dependency. Host development/tests still use Python.

## Commands

| Command | Output and operation |
|---|---|
| `self-test` | One JSON object with `ok`, `backend`, `version`, and `modules`; local codec/TLS checks without contacting a receiver |
| `interfaces` | `{"ipv4":[...]}`, up to eight LAN IPv4 addresses |
| `discover [path]` | `devices` and `unpaired`; passive, concurrent discovery. With a path, progress and final JSON are atomically written there and stdout is empty |
| `query host [name]` | Explicit connection/YouTube launch; Screen ID/name/offset or error. Retains legacy hostname and explicitly chosen non-LAN receiver support |
| `query-lan host` | Same launch operation, but only an IPv4 host on a currently active trusted LAN is permitted |
| `probe-lan host uuid path` | Passive Cast capability/Screen ID check; atomic file output `{"cast":true,"screen_id":null}` or ID/error, no stdout |

Ordinary query failures use an `error` JSON field and exit zero, as before.
Invalid command shapes exit two. A `query-lan` rejected by LAN policy exits two.
File or setup errors can exit one. The outer process watchdog exits 124 after
30 seconds, or 15 seconds for `probe-lan`. `modules` in `self-test` identifies
Rust components instead of Python filesystem paths. Detailed query error text
can differ from the Python bridge; callers should use the `error` field.

`query` is an explicit operator operation, not an automatic scan. DNS resolution
has a three-second response budget and at most one resolver thread per short-lived
process. Numeric targets need no resolver. At most two connection attempts are
made under a shared query deadline. The LAN-only commands never resolve an
untrusted hostname or accept a supplied URL.

## Discovery and resource bounds

LAN selection comes from fixed absolute `/sbin/uci` and `/bin/ubus` commands,
with bounded time and output size. Eligible interfaces are `lan` and networks
assigned to the firewall zone named `lan`; `wan`, `wan6` and down interfaces are
excluded. Active Cast targets exclude interface addresses, network/broadcast,
loopback, link-local, multicast and unspecified addresses.

mDNS IPv4 sources are limited to the exact selected LAN addresses; IPv6
multicast is limited to selected LAN device names. Other IPv4 aliases on the
same device are not implicitly enabled. Receiver endpoints selected
for automatic probing are trusted IPv4 addresses, matching the current LuCI Add
validation; IPv6-only receivers are not supported by that flow.

Discovery has a 23-second budget including LAN setup, a maximum 15-second
listening window, at most 128 receiver UUIDs, one probe per UUID, and a bounded
worker queue. The pool is created only after a candidate appears. The worker cap
is 1/2/4/8 according to available memory, matching the former Python policy.
Probes are passive and use at most six seconds or the remaining scan budget.
No receiver STOP command is sent. A Cast receiver remains a valid unpaired
candidate when its YouTube MDX channel is unavailable or closes.

Snapshots preserve UUID/id/host/port/source/name/model/manufacturer metadata,
deduplicate ready devices by Screen ID, and use stable name sorting. The optional
manufacturer field is populated from mDNS TXT when available and otherwise is
empty. Text is normalized and bounded. Writes use a same-directory `.tmp` file,
0600 permissions and rename; an existing temporary file or symlink is rejected
rather than followed. JSON snapshots are limited to 256 KiB.

## Build and verify

For host tests, install Rust/Cargo, a C compiler, pkg-config, and OpenSSL development
headers/libraries. Cargo.lock pins the dependencies.

```sh
cargo test --locked --features discovery
cargo build --locked --release --features discovery --bin sponsorblocktv-cast-bridge
./target/release/sponsorblocktv-cast-bridge self-test
```

After dependencies are cached or a vendor source replacement is configured,
`--offline` can be added. The OpenWrt parent Makefile supplies the SDK target,
compiler/linker, OpenSSL paths and Cargo build rules; a host glibc executable
should not be copied into an OpenWrt image.

The test suite covers real loopback TCP/TLS exchanges, independent CLI dispatch,
LAN parsing and boundaries, atomic snapshots, candidate deduplication, and
resource limits. The separate real multicast test is ignored by default because
it requires interface enumeration and multicast loopback support:

```sh
cargo test --locked --features discovery --test mdns_loopback -- --ignored
```

The sandbox can compile that test but prohibits the required netlink/interface
operations. Mock receiver tests do not establish compatibility with every real
Chromecast/Google TV firmware. Hardware discovery, Screen ID pairing, and the
full OpenWrt service flow still need a device test. Cast TLS accepts self-signed
receiver certificates; Cast device authentication is not implemented.

## Source

This is a synchronous, purpose-limited implementation based on the previously
built RustWRT Cast Core 0.1.1 and the existing bridge contract. The Lounge engine controls the paired YouTube app. See SOURCES.md for exact reference commits
and LICENSE for GPL-3.0-or-later terms. Cargo dependencies retain their own
licenses.
