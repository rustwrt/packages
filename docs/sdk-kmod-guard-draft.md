# SDK kmod reduction: qualification history

> Historical experimental and rollout record. The initial sections describe the pre-production experiment; see Production rollout v1 below for subsequent qualification and `ci/sdk_kmod_policy.py` for current implementation.

The official 25.12.6 Octeon SDK has 1,054 `PACKAGE_kmod-*` hidden `default m` declarations and 27 fixed `y` selections. Explicit `n` alone does not override those hidden defaults. The SDK `include/toplevel.mk` also defaults `IGNORE_PACKAGES = linux`, so generated Kconfig omits the Linux kmod definitions and their ordinary `select` edges. Merely removing the hidden defaults is unsafe (the tested WARP config lost real transitive dependencies).

## Experimental procedure

1. Prepare each **disposable SDK entry** normally: verify the SDK archive SHA256; pinned official feeds, only the entry roots and needed feed dependencies, exact packaging mode (APK/IPK), root selection; run the ordinary baseline `make defconfig`, existing config stripping, and the second `make defconfig`. Keep separate entry SDK/staging directories and no changes to the pristine SDK cache. Preserve every config/metadata and kernel snapshot before experimentation. The guard is independent of job sharding, which may group compatible entries into the same runner but must not merge staging across different configurations.
2. Compare the exact SDK layout. Only hidden literal `PACKAGE_kmod-*` `tristate` plus `default m` blocks may become `default n`, and only existing corresponding `.config` `m` values become explicit `n`. Keep fixed `y` values and all other source/config text. Reject unknown block formats, duplicated symbols, unsupported SDK layout, empty/no reduction. `neutralize_hidden_kmod_defaults` and `explicit_n_config` in the offline helper produce this text without writing the SDK.
3. Set **only the verified SDK-local** `IGNORE_PACKAGES = linux` assignment to empty (or pass `IGNORE_PACKAGES=` to every relevant make invocation; the lab used command-line overrides). Regenerate generated Kconfig from the installed feed metadata through ordinary `make IGNORE_PACKAGES= defconfig`, removing the prior generated `.config-package.in` in the disposable copy first. This reintroduces the official runtime `select` rules. Do not modify kernel `.config`, ABI, toolchain, source recipes, dependency generation or target stamps. Neither `NO_DEPS` nor `SKIP_KERNEL` is used. Preserve the candidate generation semantics on **all later make invocations** (including external-Rust prebuild's exact `package/feeds/base/openssl/compile`, which must be an extra proof root). A generated file that is accidentally refreshed with the old ignore scope is a candidate failure, not a reason to disable normal Make checks.
4. Use the standalone `ci/sdk_kmod_guard.py` read-only proof on independently captured baseline/candidate paths (requires `--base-hidden-config` with the original SDK Config-build.in) to require all of:
   - same non-kmod configuration values, all fixed built-in `y` values unchanged, same supported root values, strict subset of baseline supported module names with every removed module proven a hidden literal default m; reject malformed Kmod config values;
   - byte-identical SDK `.packageinfo` and `.packagedeps`, including actual generated metadata (the lab independently regenerated baseline `.packagedeps` via native `scripts/package-metadata.pl mk` from the captured baseline `.packageinfo` and compared it against the candidate's generated file);
   - native SDK `filter_deps` via GNU Make for every actual selected metadata package, requiring all declared roots in generated metadata and explicit Depends/Provides fields, no missing/ambiguous provider, exact retained runtime dependency tokens and providers before/after (even if removing a kmod would turn off a conditional dependency and leave the candidate apparently internally closed);
   - exact reachable native `.packagedeps` nodes, edges and recipe variants, including prebuild targets. No recipe is invoked by the query. The exact known native function digest is allowlisted and only the generated assignment, config/curdir-variable and nested if grammar is accepted. The child environment contains only PATH and C locale, not inherited Make flags/includes/config variables. Unknown Make expressions, unexpected/missing metadata or dependency results fail closed. This still does not constitute a sandbox for arbitrary unverified SDKs;
   - exact frozen SDK kernel `.config`, `Module.symvers`, builtin list, generated ABI headers, release, and every source `.ko` file and available vermagic ABI headers/optional ABI files (independent before/after directories; alias roots and compressed/alternate module layouts rejected). The caller must ensure the SDK SHA and complete source provenance are unchanged as well.
5. An actual optimized build must still run the normal aggregate Make DAG and package verification. Recheck `.config`, generated `.packageinfo`, `.packagedeps`, ABI identity and closure after the actual build and every preparatory Make step. Compare baseline/candidate native package payload hashes, modes, scripts, control fields, dependency constraints and architecture. Full archive SHA comparisons are meaningful only for same source path/timestamps/SDK/environment; cross-run origin path can change aggregate hash even when all application content is identical. Do not re-sign, repack or label a changed archive as byte-identical.

For a future integrated implementation, use a transaction in a **fresh disposable** SDK workspace, snapshot original `Config-build.in`, `include/toplevel.mk`, `.config` and complete generated `tmp` metadata before the candidate. On any unsupported/ambiguous config, missing proof, Kconfig error not present in the baseline, or graph/ABI change, discard candidate and restore the exact baseline workspace (or restart from pristine verified SDK + exact feeds). Never let a partial candidate leak to the baseline fallback, never apply this to an in-use workspace. If a build fails or its post-build config drifts, discard candidate outputs and use an independently clean baseline build within the remaining job budget; do not promote partially verified artifacts. A fallback must be recorded accurately in results. A pass by this CLI is *configuration proof only*, not a release gate or permission to activate the optimization.

## Cache and rollout constraints

- The draft script and tests are standalone only: `build_sdk.py`, workflow, planner and `BUILD_PIPELINE_INPUTS` are unchanged, so they cannot affect package production now. Do not expose a CI environment toggle that can silently vary the build under the same cache/provenance fingerprint.
- An eventual integrated builder change alters `BUILD_PIPELINE_INPUTS` and therefore all 80 currently published target fingerprints. That is an intentional provenance change; do not make a generic fingerprint exception, copy old cache markers, or label old packages with the new source/fingerprint. Include the helper and any policy files in `BUILD_PIPELINE_INPUTS` on activation.
- Actual optimization acceptance is per pinned SDK digest, packaging format/mode, selected root closure and relevant configuration. No hardcoded global WARP module whitelist. Do not merge environments with incompatible non-kmod options or package/config choices. Other architectures/selectors may use differing SDK layouts or require more kmods; guard failure keeps original baseline.
- Test WARP APK/IPK, SponsorBlockTV native including external Rust and standard Rust paths, and mixed groups with all protected dependency and payload checks before considering activation. A safe migration is review + build-only canary on explicitly authorized scope in an isolated validation workflow/checkout with no publish, then publish under a reviewed provenance policy. Do not push this draft or trigger a full rebuild. If activation later intentionally changes the pipeline, resolve the complete expected target matrix and budget before an authorized normal publication. Never quietly mark unrebuilt targets as compatible with the new pipeline fingerprint.

## Verified lab evidence (Octeon 25.12.6 only)

APK/IPK WARP: 1081→80 module config; all 278 other selected package symbols unchanged, 193 selected metadata packages closed with no missing/ambiguous deps, exactly 48 reachable build nodes and 138 edges, same variants. The hardened kernel snapshot compared 1139 fixed/optional ABI/config/module files byte-for-byte in independent SDK copies. It also proved the 165 selected non-kmod symbols with no generated metadata were exact original SDK hidden defaults; they were not counted as runtime graph nodes and cannot satisfy a reachable dependency without metadata. Mixed all six WARP+SponsorBlockTV with external OpenSSL prebuild root: same 80 kmods, 284 selected non-kmod symbols unchanged, 203 selected metadata packages, 54 build nodes/160 edges. Mixed result config-only; not a native SponsorBlockTV binary benchmark. The earlier mixed configuration comparison reused the same frozen kernel directory and is **not** a second independent kernel snapshot proof; the hardened guard intentionally rejects identical kernel paths. Independent actual SDK output/content proofs must be reported separately.

## Isolated experimental builder transaction

The candidate branch now implements the previously described transaction in
`ci/sdk_kmod_transaction.py`, called **only** by the direct builder command
`python ci/build_sdk.py --entry <entry.json> --output <empty-dir> --experiment-kmod-closure`.
The normal shard builder does not pass this flag and never uses the experiment.
For independent baseline evidence, the mutually exclusive
`--experiment-kmod-baseline` mode produces a normal fresh build and records its
baseline signature and kernel snapshot digest. Neither experimental mode accesses
the completed-package cache; both isolate external Rust prebuilt cache.
The experimental workflow must not dispatch publish, reuse production artifacts,
or update release assets. Run each format in independent SDK staging; do not
share compiled staging directories across entries.

The transaction starts after the normal two-pass configuration and packaging-mode
selection. It captures the exact original `.config`, `Config-build.in`,
`include/toplevel.mk`, Makefile, and generated package/target/feed metadata,
and hashes the frozen kernel immediately before changing anything. It replaces
only the verified SDK-local `IGNORE_PACKAGES = linux` block and literal hidden
module defaults, then regenerates native package Kconfig. A persistent SDK-local
edit is intentional: every future Make invocation, including the external OpenSSL
prebuild, sees the same real graph. The aggregate recipe build still uses normal
dependencies and freshly built assets. Post-defconfig, post-OpenSSL and
post-aggregate checks compare source/config/metadata and frozen kernel bytes and
repeat the graph proof. The only metadata normalization is `.packageusergroup`:
the official Perl generator iterates hash keys randomly; native IPK's
`resolve_file_mode_id` looks up numeric ID by unique type/name. The guard rejects
unknown record syntax and duplicate identities before sorting complete records.
No other generated metadata, dependencies, module files or ABI values are
normalized.

Any failed proof or optimized build abandons the entire disposable SDK and all
candidate outputs; fallback creates a separate clean SDK from verified pristine
cache/archive and normal pinned feeds. If the original baseline signature/kernel
digest were captured, the clean fallback must match them; it cannot reuse
candidate staging, package files or external Rust prebuilt binaries. Failure
of the baseline is an actual failure, not a successful fallback. Only after all
checks and normal collection succeed is the selected attempt's package directory
moved to the user-specified experiment output. The result explicitly identifies
`optimized`, `fallback`, or independent `baseline`. A fallback is not proof
that the optimized build works. The CI comparator must require actual optimized
status and compare baseline signature and frozen kernel hash with the independent
baseline run, plus all output payloads/control/dependency metadata, before any
later decision to enable production.

The new guard and transaction files are included in the build pipeline fingerprint.
This is an intentional candidate provenance change, even though ordinary CI
still uses the original behavior; do not merge or trigger a full matrix until
the isolated canary and broader SDK-mode validation have succeeded.

## Production rollout v1

The independent GitHub canary run 51941682915 compared all twelve native
archives (six APK, six IPK) with exact SHA256 equality; package-level and
semantic checks also passed. Production planning now selects a versioned
guarded-or-baseline policy for the qualified Octeon 25.12.6 SDK digest,
APK/IPK modes, and subsets of the tested application root family. No
hardcoded module whitelist. Other SDKs remain on the normal baseline until
qualified by independent native evidence; the generic graph proof remains
available for upcoming canaries. The actual native DAG is queried first:
if no kernel recipe is reachable, no Kmod changes or additional defconfig
are attempted. Seven minutes are reserved per guarded workspace within
the estimated 300-minute hard job cap, before optional peer-cache wait.

Production does not use experimental isolated prebuilt mode. A rejected
pre-build proof restores the original configuration, source files and entire
generated tmp tree, plus verifies frozen kernel identity. If exact rollback
cannot be proven, fail closed; after a compile has begun any proof/build
failure fails the entry rather than performing a second potentially
over-budget build. Successful results carry explicit policy/status/proof
evidence per record, validated against the planned entry by completed
cache and publisher. Baseline fallback is a valid normal build under the
planned guarded-or-baseline policy, never labelled optimized; do not cache
such a fallback so a later run can retry the guard. No-kernel status is
a separately auditable baseline decision. The external Rust prebuilt
cache is versioned by exact source/SDK/native solved configuration and
metadata, packaging-only bit excepted; binary digests and sizes must
match its manifest. Restore of the exact historically verified Cargo
cache key retains registry/toolchain/ccache data; legacy unmanifested
prebuilt binaries are not reused. The pristine SDK/archive/feed/source
cache identity is unchanged.

The new shared build inputs deliberately change the full pipeline hash.
The one exact atomic source-blob transition is classified policy-only
so it does not cause an unrelated full rebuild: untouched existing state
keeps its prior real fingerprint/SDK identity. All newly selected outputs
use the new fingerprint, and any different shared build input change is
global as before. This is not a claim of optimized bytes for old assets.
