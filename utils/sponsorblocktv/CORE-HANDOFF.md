# SponsorBlockTV external Core

The architecture-independent backend, LuCI app and Vietnamese translation each
ship one IPK and one APK. Rust Core is built separately in
`rustwrt/sponsorblocktv-core`, with one archive per supported architecture.

## Signed stable contract

The single mutable release is `stable`. The backend fetches its exact manifest
and detached Ed25519 signature, validates the pinned public key, schema 2,
protocol API 1, full supported architecture partition, sequence, version and
revision, issuance and expiry. The archive name is
`sponsorblocktv-core_<version>-r<revision>_<arch>.tar.gz`. Only the three named
members for the exact architecture are extracted. Their size, SHA256, ELF ABI,
compiled role, source, API, revision and common build identity are checked before
activation. No unsigned fallback or user-supplied URL/executable is allowed.

Verified releases are stored immutably by manifest SHA256. The high-water
sequence is monotonic. Renewal of identical signed binaries does not replace the
running Core. The manager preserves the old current release until a successful
activation. After successful activation, the manager removes unused, verified
older releases when their executable paths are no longer in use. A failed
activation retains the previous working Core; no manual Core rollback is offered.

## Automatic update and running-engine handoff

On a genuine first installation, the independent worker provisions the newest
signed stable Core even when automatic updates are disabled. LuCI can request
the same bounded, locked first-install operation. The manager proves absence
of current releases and previous activation records before installing, and
checks again under its activation lock. It never treats an incompatible or
partially present Core as absent, never changes the automatic-update preference,
and never starts or restarts the service while provisioning. Failed background
provisioning attempts back off for five minutes from completion and are limited
to three per worker lifetime; the administrator can retry explicitly. A short
activation-lock probe prevents a known-blocked download without locking the
service over network work; the final commit reacquires the lock and rechecks
procd absence. A concurrent request that finds Core already installed returns
success only after verifying the existing immutable signed payload.

For installed Core, the independent worker checks every 30 minutes by default,
with automatic updates enabled unless the administrator opts out. A failed check backs off;
an authenticated candidate may be staged while service is running.

A stopped service can switch the current link under the exclusive activation
lock. For a running service, only a Core advertising handoff API 1 can be
requested to attempt a signed candidate. Earlier Core versions (including r4),
unknown state, active receivers, pending mutations, unconfirmed audio ownership
or insufficient worker quiescence cause deferral. The manager does not infer
safety from the public Disconnected label and never stops a running engine
to update it.

The running Core revalidates the signed candidate against its compiled
architecture, version and revision, verifies its retained file descriptor,
checks the configuration snapshot, and coordinates its workers before replacing
its own image. Its listener and daemon ownership lock are retained. The new
image checks the inherited ownership and configuration before serving. The
backend independently verifies the unchanged PID, changed engine epoch,
expected revision/source/architecture and exact running executable SHA256 before
switching the current link. An invalid or deferred candidate leaves the old
selection untouched. If the new image fails to start after replacement, the
previous link remains available to the service supervisor.

The first transition from a pre-handoff Core needs a conventional service
startup. Subsequent supported upgrades can occur in place when proven quiescent;
this is not a promise to transfer an active YouTube/Cast session.

## Qualification

Isolated OpenWrt 25.12.7 x86_64 VM test with independently signed TEST-ONLY r101
and r102: backend auto-apply preserved PID, listener, daemon lock and config;
running executable digest and epoch changed as expected; previous release was
retained. Invalid signature was rejected without changing the running image.
No paired TV was active in that VM. Physical TV/audio continuity still requires
device testing. Production archives must pass the full architecture CI and use
the genuine stable signature; test artifacts and test trust roots must never
be published or merged.
