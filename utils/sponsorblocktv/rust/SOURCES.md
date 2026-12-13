# Source provenance

The Cast core was introduced from `rustwrt-cast-core` 0.1.1, built and tested on
2026-12-13. It is a new synchronous implementation informed by protocol/source
references, rather than copied whole third-party client libraries. The following
exact reference commits were examined and retained in the earlier standalone
core archive. That reference payload is not duplicated in this package.

| Project | Commit | Relevant references |
|---|---|---|
| [cast-sender](https://github.com/haecker-felix/cast-sender) | `6fe4c3e90db5e3bcccd9f0fb4869cfa9c252f6b2` | `src/client.rs`, `src/proto/cast.rs`, connection/heartbeat/receiver namespaces; MIT |
| [oxicast](https://github.com/denniskribl/oxicast) | `f547a11640cd5b79be3732ad9eb9402481c2549a` | `src/proto_gen.rs`, `src/discovery.rs`, `src/client/router.rs`; MIT OR Apache-2.0 |
| [PyChromecast](https://github.com/home-assistant-libs/pychromecast) | `e9eb41629d44963a0a1dfaaba0f1715e99bcfac4` | `pychromecast/config.py`, `pychromecast/controllers/youtube.py`; MIT |
| [RustWRT packages](https://github.com/rustwrt/packages) | `0c03a04e47cb345d81edb1023f3e0413b7822556` | Python bridge CLI/JSON contract, `discovery.uc`, package layout; package GPL-3.0-or-later |

The standalone starting archive SHA-256 was
`c77fda391e98d580166ce2841d4405c9e7454ab6ebd2f21a545f0cb9301e58a1`
(`rustwrt-cast-core-v0.1.1-offline.zip`).

Integration-specific code adds the CLI dispatcher, LAN adapter, bounded
concurrent scan coordinator and atomic progress publisher. The Rust engine handles Lounge. Existing ucode DIAL and LuCI integration
remain in their package locations. Dependency
source/version checksums are recorded in Cargo.lock. The Rust core and adapter
are GPL-3.0-or-later; Cargo dependencies keep their respective licenses.
