# SponsorBlockTV external Core — backend migration branch

The packages repository ships architecture-independent **sponsorblocktv**
(UCI/procd/pairing/runtime manager) and **luci-app-sponsorblocktv** (LuCI), plus
the Vietnamese translation package. All three use one APK and one IPK each.
Core handles playback metadata directly; the compatibility watch-page helper
uses system curl, so no private native C or Rust code is built in packages.
Existing UCI/data and the separately authenticated Core store are preserved.

## Producer contract (for Muse / rustwrt/sponsorblocktv-core)

Core uses three roles, distributed in a single archive per architecture:
`sponsorblocktv-core-<OpenWrt package arch>.tar.gz`. The tar archive contains
`<arch>/sponsorblocktv-engine`, `<arch>/sponsorblocktv-cast-bridge`,
`<arch>/sponsorblocktvctl` and may contain build-identity metadata. The
backend extracts only the three expected members to private files via
`tar -xO`, verifies each size and SHA256 against the signed manifest, verifies
ELF class/endianness/machine/architecture flags, and performs role/API/version/
source/build-ID checks before activation.

**Current Core repo publishes schema 1 unsigned manifest**, not the schema
below. That is deliberately not accepted. The branch must not activate unsigned
Core assets. Muse should extend the aggregate/release step to generate:

```json
{
  "schema": 2,
  "repository": "rustwrt/sponsorblocktv-core",
  "channel": "stable",
  "sequence": 1,
  "issued_at": 1800000000,
  "expires_at": 1800604800,
  "release_tag": "core-v0.2.0-r1",
  "core_version": "0.2.0",
  "build_revision": 1,
  "protocol_api": 1,
  "source_sha": "<40 lower-case hexadecimal Git commit>",
  "arch_count": 35,
  "binary_count": 105,
  "targets": {
    "x86_64": {
      "archive": {
        "name": "sponsorblocktv-core-x86_64.tar.gz",
        "size": 123456,
        "sha256": "<64 lower-case hexadecimal>"
      },
      "binaries": {
        "sponsorblocktv-engine": {"size": 100000, "sha256": "<64 hex>"},
        "sponsorblocktv-cast-bridge": {"size": 90000, "sha256": "<64 hex>"},
        "sponsorblocktvctl": {"size": 30000, "sha256": "<64 hex>"}
      }
    }
  }
}
```

Example intentionally abridged. Actual manifest MUST have all 35 targets, all
105 binaries, verified aggregate, SHA256 and exact sizes of final tar.gz files.
Set build revision consistently in compiled core-info, not a hardcoded zero;
the three executables report the same build ID for a given arch. Use immutable
release tags, monotonic signed release sequence and credible UTC issuance/expiry
(maximum 7 days). Sign the *exact* final JSON bytes with a dedicated Ed25519
usign key: `usign -S -m manifest.json -s PRIVATE_KEY -x manifest.sig`. The key
must be owned by the Core publisher, not generated or downloaded by the backend.
Provide the public key via trusted project coordination; package it at
`/usr/share/sponsorblocktv/core-release.pub` (root-owned 0644). No private key
in source, no public key fetched from the same untrusted network response.
Publish manifest.json + manifest.sig with the versioned release assets, then
update the latest release pointer only after full validation. An expired
manifest needs a freshly signed metadata generation, not a replacement binary
under the same immutable tag. The implementation rejects a changed manifest
with the same sequence, so increment sequence for refreshed signed metadata.

## Runtime

- LuCI checks package dependencies separately from Core. When there is a
  trusted key and no installed Core it starts a bounded background install;
  otherwise reports the specific reason (missing signing key, incompatible
  release, unsupported architecture, verification failure).
- Existing legacy RPC methods remain wired via the engine adapter; IPC v1
  compatibility depends on Core. Without verified Core, rpcd advertises the
  expected methods and returns service unavailable, not fabricated connected
  devices.
- Core assets live under `/usr/lib/sponsorblocktv-core/releases/<manifest SHA>`,
  with a private persistent store and atomically replaced current symlink. An
  update refuses to activate while a service is running; stop first, then
  update and start. Rollback is an explicit local admin operation when stopped,
  retains high-water sequence, and returns to the previously verified directory.
- LuCI checks for a newer compatible signed manifest at most once per six hours.
  Discovery downloads metadata only. Explicit update is offered after the user
  stops the service; it never interrupts a running daemon.
- **No unsigned fallback, no default signing key yet, no auto-update of a
  running daemon, no package postinst network fetch.** This branch is not
  qualified for stable until Muse's actual signed Core release and runtime
  compatibility are verified on the router. CI host tests do not establish
  target/device qualification.
- Fixed sources: `https://github.com/rustwrt/sponsorblocktv-core/releases`;
  latest manifest is used only for discovery, verified archive comes from
  immutable signed tag. Never use a URL or path from LuCI to fetch/execute code.

### r13/r19 automatic update trial (not a stable release)

The independent procd worker checks the signed stable manifest every 30 minutes
(default enabled, preference persisted outside package-owned config). Failed checks
back off for five minutes. While the supervised engine exists, the worker can
stage authenticated bytes and revalidate them later, but cannot activate them.
Core r4's public disconnected state cannot prove that reconnect, mutation or audio
ownership is quiescent. Unknown service state is also a deferral. The trial never
stops, restarts or starts the existing engine.

Before switching while the service is absent, the manager rechecks the preference,
release signature/expiry/sequence, per-binary hashes/ABI/role, and takes the
exclusive activation lock shared by the engine startup wrapper. A failed switch
restores the old link. Same-digest renewal does not replace the running binary.
No arbitrary release URLs, paths, unsigned assets or production-key changes.

True no-restart activation of a running engine requires a separate Core contract
with worker quiescence, replay-epoch safety and verified running identity. This
trial does not establish that contract or TV/audio continuity. Device and procd
qualification, runtime activation/rollback, and memory/storage checks are required
before ever merging or releasing.
