# RustWRT package development

Canonical workspace: D:\REPO\RustWRT\packages.
Use this source feed; do not create standalone package repositories.
Work only on the explicitly requested project.

## Source layout and publication
- WARP: net/warp, luci/luci-app-warp, luci/luci-i18n-warp-vi.
- SponsorBlockTV: utils/sponsorblocktv, luci/luci-app-sponsorblocktv, luci/luci-i18n-sponsorblocktv-vi.
- NetBraid: local-only at D:\REPO\RustWRT\netbraid, outside this repository, until explicitly approved for publication. Do not add it to Git.
- rustwrt-pkgmgr: local-only at D:\REPO\RustWRT\rustwrt-pkgmgr, outside this repository, until explicitly approved for publication. Do not add it to Git.
- Keep private keys, local build outputs, NetBraid and rustwrt-pkgmgr excluded from Git. Never force-add ignored files.
- Maintain concise English README.md and matching Vietnamese README_VI.md with reciprocal links.

## Mandatory build output
All completed package builds, including test and candidate builds, must be collected under:
  Windows: D:\REPO\RustWRT\packages\releases
  WSL: /mnt/d/REPO/RustWRT/packages/releases

Use:
  releases/candidates/<project>/<exact-firmware>/<architecture>/<build-id>/
  releases/github/<release-tag>/

Use the exact SDK firmware version and target architecture; use all/noarch only for genuinely architecture-independent artifacts. Keep IPK and APK target sets separate. Use a unique build ID and never silently overwrite a tested build or mutate a published release. An SDK or tool may need an intermediate work directory; copy the resulting IPK/APK, indexes, manifest, checksums and relevant verification evidence into the canonical output before reporting a completed build. Do not report an intermediate SDK path as the final output. Keep existing artifacts unless cleanup has been explicitly authorized or the project-specific verified cleanup policy applies.

NetBraid output belongs under releases/candidates/netbraid only. Do not include it in a GitHub release until explicitly approved. Experimental builds are not stable releases.
Only verified, complete release asset sets may be staged under releases/github/<release-tag>. Include package-feed.json and required native signed APK indexes plus SHA256SUMS when preparing a release. Never store private signing keys in releases. Do not upload package binaries to Git or Cloudflare Pages; GitHub Releases of rustwrt/packages are the publication destination. Publish only with explicit authorization and passing release gates. No stable release claim without real target verification.

## Build and test
Use matching trusted OpenWrt SDKs for IPK (24.10) and APK (25.12); do not assume compatibility. Run relevant project tests before packaging, validate package metadata, dependencies, signatures and hashes, and test install/upgrade on the intended target where available. Report actual commands, output locations, pass/fail and unverified areas. Never fabricate release evidence. Preserve configuration and avoid unrelated changes.

## Mandatory LuCI UI workflow
When creating, editing, reviewing or testing LuCI interfaces, read the installed SKILL.md files under C:\Users\Khai\.agents\skills: ui-ux-pro-max, frontend-design, design-system, impeccable, playwright-dev (when available).
Use native LuCI JavaScript views, rpcd/ubus, UCI and existing styling. No React, Next.js, Tailwind, CDN assets or heavyweight dependencies in router UI. Preserve 24.10 IPK / 25.12 APK compatibility. Verify accessibility, mobile/desktop layout, validation, errors and loading/empty states.
Trace every UI field/action to its actual UCI/RPCD/backend contract. Never show fake metrics, success or unsupported operations. Run syntax and focused tests, and verify actual browser interactions on the OpenWrt VM where possible. Do not claim browser testing without evidence.
Keep technical terminology in English consistently, including Dashboard, Ruleset, Rule, Routing, Interface, Gateway, DNS, DHCP, NAT, Firewall, VLAN, VPN, Proxy, Captive Portal, Detection, Traffic, Connection, Session, Policy, CIDR, SRS, MMDB, API, RPCD, UCI, ubus, LuCI, OpenWrt, IPK, APK, IPv4, IPv6. Translate explanatory natural language, not canonical technical identifiers.
Follow nested project AGENTS.md for additional constraints.

## Version policy
SponsorBlockTV and WARP corrections retain their current published PKG_VERSION/PKG_RELEASE until the owner authorizes a change. Other packages keep independent versions. Preserve previously verified binaries and their digests.

Each package owns its own PKG_VERSION and PKG_RELEASE. SponsorBlockTV and WARP use the correction baseline above. Change only the affected packages and their necessary dependent packages; do not bump or rebuild unrelated packages solely because a repository release changes. Upstream API identifiers and third-party versions are independent of the package version. Never relabel old binaries.
There is no root VERSION file or shared package version; package versions are independent. Preserve published tags and binaries. Use the single stable collection tag and list only current release information. Use a complete latest package inventory, carrying unchanged verified assets with their original filenames, versions and digests. Do not publish a partial inventory to the current latest-release feed. This is a release policy; automatic carry-forward tooling must be validated before use.
Avoid presenting a single version as the version of all RustWRT packages in public documentation. Report build targets separately from verified installation compatibility.
 
## README policy

Keep root README files concise and bilingual, with links to the website, package catalog and installation guide where relevant. Do not distinguish package sources in generic user-facing content or duplicate package inventories and feed-composition explanations. Keep necessary project-specific build, test and migration instructions in developer READMEs. Preserve third-party notices and local-only project boundaries. Verify current deployment/release claims, UTF-8 Vietnamese text and reciprocal links before publication.

For WARP corrections, retain the current published version/revision and verify install or upgrade on the test VM without removing dependencies. Do not publish commit history. Existing public asset replacement requires coherent source, checksums and indexes; do not report it completed before validation.

The collection release tag is stable; never use date tags, build suffixes or a shared package version as the collection tag. Package versions remain independent. Publish only a reviewed final source snapshot, not local development history; never promise already-public objects are erased.

WARP post-install must report a pending netifd restart as an informational stdout message, not stderr. Never restart networking automatically or remove dependencies when installing or reinstalling WARP. Test the actual native package scripts.

WARP detailed read-only status belongs under Status > Cloudflare WARP (admin/status/warp), not Network. Keep protocol configuration in Network > Interfaces. Overview link and menu route must match; test both.

Public documentation describes current package names and behavior only. Do not publish historical rename or migration narratives. When the owner explicitly requests a history-free publication, publish one reviewed root snapshot with the stable tag pointing at it; preserve release assets and verify remote refs and digests. Old external clones or GitHub caches cannot be guaranteed erased.

Owner policy: use a single rolling GitHub release/tag stable. Package versions and revisions remain independent. For authorized stable replacements, verify complete asset digests, signatures and production feed redirects before retiring any temporary release/tag. Maintain a reviewed root source snapshot when the owner requests no history. Do not bump unrelated packages.

WARP PMTU recovery is adaptive and per-tunnel: only probe after failed HTTPS, require repeatable small-packet success and large-packet loss, never hardcode a router-specific MSS, keep IPv6 link MTU >=1280, and scope nftables rules to the owned transport with teardown cleanup. No default route or unrelated firewall changes. Minimal systems without nftables retain normal behavior; report lack of recovery. Test healthy paths, failed HTTPS, IPv4/IPv6, ownership and teardown; do not claim UDP/QUIC repair.

SponsorBlockTV is the project/package name. Use sponsorblocktv for UCI, ubus, init, runtime and data paths; install as a new package, without migration from former package names. The upstream SponsorBlock service name remains unchanged.

Canonical website/feed repository: rustwrt/rustwrt-site (local directory D:\REPO\RustWRT\rustwrt-site); it only syncs, indexes, signs and deploys the feed, never rebuilds packages. The public website remains rustwrt.pages.dev.

## Third-party package scope

Only publish packages unavailable in the official OpenWrt repositories for the intended firmware release and CPU architecture. Check the exact package name against official base, packages, luci, routing, telephony and target-specific feeds before adding it. Resolve runtime dependencies recursively, including virtual providers and version constraints. Reuse official dependencies; do not rebuild or mirror them. If a package is official for one target but missing on another, restrict third-party publication to the missing targets. Treat missing or inaccessible official inventory as unknown, not evidence of absence. Preserve verified upstream release URLs, binary audit and signature requirements. Do not publish a dependency-incomplete installation set. Keep official-package exceptions out of the public feed unless the owner explicitly authorizes them.

## Minimum firmware support (owner policy)
Support numbered OpenWrt-family firmware releases from 24.x onward (major >= 24). Do not add builds or versioned install feeds for older series. Write series labels as 24.x, 25.x, 26.x, etc., with exactly one dot; retain exact upstream release identifiers, versions, ABI, paths and package metadata unchanged. Minimum version is not a compatibility guarantee: preserve native package-manager detection and per-target verification. Unknown/unversioned snapshots and generic legacy routes do not establish supported firmware compatibility. Preserve historical artifacts; do not rename or delete them solely because of the new support floor.

## Firmware and package feed version granularity
Firmware Selector and ImageBuilder retain exact upstream releases (e.g. 24.10.8, 25.12.6; KWRT uses its actual upstream 25.12). Packages UI and generic RustWRT/thirdparty feed URLs use major.minor (24.10, 25.12), never individual patch numbers. Keep exact native upstream, ABI, kernel/target-specific signed indexes and historical artifact paths unchanged; never bypass series-wide compatibility or signature checks.
