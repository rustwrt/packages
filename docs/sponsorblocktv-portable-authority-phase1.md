# Portable Backend authority / effective snapshot (historical Phase 1 candidate)

> Historical design and synthetic proof, not the current product contract. Some features and authority paths below were superseded by later implementations. See the current [Core handoff contract](../utils/sponsorblocktv/CORE-HANDOFF.md) and source for current behavior.

Pure ucode model against exact portable-boundary packages and Core, no source integration, disk/network/VM/worker writes. The separate Core agent's phase1 wire contract is normative; this code emits its exact ASCII digest input and validates its normalized object.

## Ownership and private canonical envelope

The backend becomes sole configuration writer after a later **atomic cutover**. Keep an opaque strictly validated canonical registry JSON string (all 515 profile definitions, selected IDs, Custom policy, boolean statistics consent, retained inactive TV rows and full u64 revision). This is not the old Core-owned registry path. Proposed private authority envelope:

```
{
  schema: 1, revision: "1", previous_digest: null, runtime_digest: "hex64",
  registry: "<strict canonical registry JSON, opaque full u64>",
  devices: [{id,screen_id,name,name_source,offset_ms}], // active, MD5-bound exact identities
  schedules: [{id,schedule:{enabled,windows:[{days,start,end}]}}], // all retained TV ids
  channel_whitelist: [{id,name}]
}
```

The normalized **runtime** snapshot has only revision chain, digest, active identity/offset, canonical exact eight effective behavior keys, boolean statistics consent, per-TV schedule, sorted whitelist IDs. No display names, profile IDs, UCI paths/sections, pairing tokens, raw credentials, stats counters/history or developer settings. Current API URL/proxy/join name and other global runtime fields are phase2 per the Core protocol; original UCI untouched in this phase. Do not activate this wire as a full runtime configuration until those contracts exist.

Profile global edit resolves same selected canonical definition on every active attached TV, never copies it to Custom. Distinct inactive registry rows and their schedules are retained but not emitted to runtime. Stable active ID is exact existing MD5(screen_id); duplicate/raw alias/missing registry binding refused. Legacy inactive rows lack raw screen identity provenance: don't resurrect an inactive binding from a hash alone without new exact identity admission. Counter/history files remain unchanged and separate from configuration/consent; migration emits no counter operations.

## Pure adapter contract

`make_model({inspect_registry, parse_policy})`:

- `inspect_registry(raw)`: trusted strict duplicate-key/UTF-8/Unicode-aware registry inspector with full u64 validation, returns actual existing Core offline planner inspect shape `{status:'ready',registry:'canonical JSON string',revision:'u64 decimal'}`. Raw is validated **before** ucode decodes trusted canonical bytes, decoded revision consistency checked; canonical raw string retained, never reserialized through JS. Future portable backend may replace the inspector with equivalent independent validator.
- `parse_policy(raw)`: trusted strict JSON object decoder rejecting duplicate keys recursively, bounded (raw <=4096). Plain ucode `json()` is not enough for arbitrary source bytes. Stale legacy behavior/consent ignored when canonical registry exists; present schedule validated, sorted and duplicate windows refused. Explicit missing sidecar means disabled empty schedule.
- `prepare_migration(cap)`: exact source capture `{uci_raw,registry_raw,legacy_marker,policy_rows:[{id,raw}],authority_raw,cutover_marker}`, every retained registry TV's policy sidecar captured once (including null absent). Existing canonical r18 registry required: if marker present but missing registry, typed `PROFILE_REGISTRY_MISSING`; if both absent, separately authorized genuine legacy migration planner required, NEVER auto-seed stale sidecars. A registry ID missing from active UCI is retained; paired UCI ID missing from canonical registry is `REGISTRY_RECONCILE_REQUIRED`. No existing authority/marker overwrite. If cutover marker present and authority absent: `AUTHORITY_MISSING`, no re-seed. Malformed markers, raw UCI, duplicate/invalid whitelist entries, profile closure, schedule/identity failures all refuse migration. Existing UCI supported/default data directory only, per current exact read-only codec.
- `validate_authority(raw)` verifies canonical representation and effective runtime digest. `project(raw)` returns wire snapshot. `validate_runtime_snapshot(raw)` rejects malformed/noncanonical fields, digest mismatch, wrong identity, duplicate/unsorted arrays/rows, invalid revision/digest shape; raw transport must enforce Core 262144-byte bound before parsing. `digest_bytes(raw)` emits exact wire input. Revision strings avoid JS/u64 rounding. Chain against actual prior digest and authorization comes in phase2 (shape only in phase1).

Plan `{status:'ready',authority,snapshot,guards}` is INTERNAL, never expose raw private object to UI. Guards include exact bytes of old UCI, registry, legacy initialization marker and each legacy policy file, plus absence of new authority and cutover marker. Runtime digest is not authorization. Input capture must be done under actual lifecycle/activation/config writer fencing and exact safe filesystem reader. Synthetic fixture uses local-only known inputs.

## Atomic cutover gate (future integration; deliberately not implemented)

1. Install mutually compatible backend/portable Core code and a startup guard **before** authorizing cutover. Old Core launch must be fenced whenever cutover journal, new authority or durable cutover sentinel exists; do not rely on ordinary app UCI write locks to fence uncooperative generic UCI writers.
2. Stop service and acquire existing lifecycle/activation/config-exclusive admission; require no pending UCI or private restore journal. Snapshot exact source bytes under trusted bounded fixed-path reads; capture every retained policy sidecar. Retain canonical stats/history files byte-for-byte; no legacy policy rewrite.
3. Build pure plan; recheck every guard including exact absent authority and marker; stage strict validated private authority bytes 0600 and fsync. Publish dedicated durable cutover journal BEFORE rename. Journal/cutover recovery must distinguish precommit (discard private stage only) from committed (verify exact authority bytes and complete sentinel), never rewrite old UCI/registry or guess.
4. Atomically publish the single canonical authority file; durable initialization marker after successful authority rename/sync. On crash after publication but before marker, existing authority/journal is sufficient to fence old Core; backfill validated marker from exact authority. Marker exists + missing authority or invalid authority = fail-closed; no legacy fallback. Core only consumes effective normalized committed snapshot after backend authority+cutover verification. Backend is sole writer, old Core/legacy policy writes disabled explicitly.
5. For later settings transactions, backend stages validated authority revision N+1 with actual current digest as previous, creates one atomic commit, publishes effective snapshot privately with CAS/idempotent apply semantics. No independent Core persistence. Metadata-only edits can still advance authority revision/digest chain; chain admission is a later protocol task.
6. Backup/Restore/Re-pair must use **new authority+stats sidecars** after cutover, never legacy direct registry writer. Existing root-private backup remains readable. Restore/re-pair use exact registered raw identities, selected profile IDs and Custom settings, independent schedule/consent and counters, no raw UCI overwrite, no duplicate counter transfer. Include authority before/after in fixed-key journal, exact backup revision preview CAS and local-history invalidation. Do not enable old private restore path against the new authority unless it explicitly rejects mixed authority. No portable Export/Import UI.

## Actual checks

Native historical host ucode: 6/6 synthetic pure fixture PASS. The digest fixture intentionally uses a synthetic hash shim for general cases and a known parity vector for the shared independent fixture. Actual emitted ASCII wire bytes SHA256 using Python stdlib:
`60a0f0d045881f729fe32e37e004583f32afbcc53a5a66737a67997df4668c9b`, matching Core agent vector. No compiler/build, daemon activation, remote access or target runtime. Production exact digest implementation, strict JSON sidecar parser, full backend authority/revision transaction, transport and actual VM are not verified by this fixture.
