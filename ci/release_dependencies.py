"""Release-only dependency readiness for verified RustWRT package records.

External OpenWrt/KWrt feed dependencies remain outside this local package
publication gate. A local alternative is accepted only with actual compatible
verified provider coverage. Unknown local version syntax fails closed.
"""
from __future__ import annotations

import re
from typing import Any

_NAME = r"[A-Za-z0-9][A-Za-z0-9+_.-]*"
_LOCAL_PREFIX = re.compile(rf"^!?({_NAME})(?=$|[^A-Za-z0-9+_.-])")
_IPK = re.compile(rf"^({_NAME})(?:\s*\(\s*(<<|<=|>=|>>|=|<|>)\s*([^()\s,|]+)\s*\))?$")
_APK = re.compile(rf"^(!?)({_NAME})(?:\s*(>=|<=|=|<|>)\s*([^<>=~\s,|]+))?$")
_IPK_VERSION = re.compile(r"(?:(\d+):)?([0-9][A-Za-z0-9.+~_-]*)(?:-([A-Za-z0-9.+~]+))?")
_APK_VERSION = re.compile(
    r"([0-9]+(?:\.[0-9]+)*)([a-z]?)(?P<suffix>(?:_(?:alpha|beta|pre|rc|cvs|svn|git|hg|p)[0-9]*)*)"
    r"(?:~([0-9a-fA-F]+))?(?:-r([0-9]+))?"
)
_APK_SUFFIX = {name: index for index, name in enumerate(("alpha", "beta", "pre", "rc", "", "cvs", "svn", "git", "hg", "p"))}
_IDENTITY = ("track", "firmware", "manager", "format")
_NATIVE_IDENTITY = ("architecture", "abi_family", "sdk_sha256")


def _cmp(a, b) -> int:
    return (a > b) - (a < b)


def _ipk_parts(version: str) -> tuple[int, str, str]:
    # opkg uses an epoch, upstream version, and the last hyphen as the
    # revision separator. Match only valid ASCII package-version characters.
    match = _IPK_VERSION.fullmatch(version)
    if not match:
        raise ValueError(f"unsupported IPK version: {version!r}")
    epoch, remainder, _ = match.groups()
    raw = version.split(":", 1)[-1]
    upstream, sep, revision = raw.rpartition("-")
    if not sep:
        upstream, revision = raw, ""
    if not upstream or (sep and not revision):
        raise ValueError(f"unsupported IPK version: {version!r}")
    return int(epoch or 0), upstream, revision


def _ipk_revision_cmp(a: str, b: str) -> int:
    # Ordering defined by OpenWrt opkg's libopkg/pkg.c: compare nondigits
    # with tilde first, then digits by numerical value (ignoring leading zeros).
    def rank(c: str) -> int:
        if c == "~":
            return -1
        if not c or c.isdigit():
            return 0
        return ord(c) if c.isalpha() else ord(c) + 256

    i = j = 0
    while i < len(a) or j < len(b):
        while (i < len(a) and not a[i].isdigit()) or (j < len(b) and not b[j].isdigit()):
            x = a[i] if i < len(a) else ""
            y = b[j] if j < len(b) else ""
            order = _cmp(rank(x), rank(y))
            if order:
                return order
            if x and not x.isdigit():
                i += 1
            if y and not y.isdigit():
                j += 1
        start_i, start_j = i, j
        while i < len(a) and a[i].isdigit():
            i += 1
        while j < len(b) and b[j].isdigit():
            j += 1
        order = _cmp(int(a[start_i:i] or "0"), int(b[start_j:j] or "0"))
        if order:
            return order
    return 0


def _apk_tokens(version: str) -> list[tuple[int, str | int]]:
    # Alpine apk-tools src/version.c token order and suffix precedence.
    # APK decimal components with leading zeros compare as raw strings.
    match = _APK_VERSION.fullmatch(version)
    if not match:
        raise ValueError(f"unsupported APK version: {version!r}")
    digits, letter, suffixes, commit, revision = match.groups()
    def number(s: str) -> int:
        value = int(s)
        if value > 2**64 - 1:
            raise ValueError("APK numeric version component exceeds uint64")
        return value
    components = digits.split(".")
    tokens: list[tuple[int, str | int]] = [(0, number(components[0]))]
    for c in components[1:]:
        number(c)
        tokens.append((1, c))
    if letter:
        tokens.append((2, letter))
    for name, count in re.findall(r"_([a-z]+)([0-9]*)", suffixes):
        tokens.append((3, _APK_SUFFIX[name]))
        if count:
            tokens.append((4, number(count)))
    if commit:
        tokens.append((5, commit))
    if revision is not None:
        tokens.append((6, number(revision)))
    return tokens + [(7, 0)]


def compare_versions(a: str, b: str, fmt: str) -> int:
    """Return -1/0/+1 under the native package manager's ordering."""
    if fmt == "ipk":
        ae, av, ar = _ipk_parts(a)
        be, bv, br = _ipk_parts(b)
        return _cmp(ae, be) or _ipk_revision_cmp(av, bv) or _ipk_revision_cmp(ar, br)
    if fmt != "apk":
        raise ValueError(f"unsupported package format {fmt!r}")
    for (ak, av), (bk, bv) in zip(_apk_tokens(a), _apk_tokens(b)):
        if ak == bk:
            if ak == 1 and not (str(av).startswith("0") or str(bv).startswith("0")):
                order = _cmp(int(av), int(bv))
            else:
                order = _cmp(av, bv)
            if order:
                return order
        else:
            if ak == 3 and av < _APK_SUFFIX[""]:
                return -1
            if bk == 3 and bv < _APK_SUFFIX[""]:
                return 1
            return _cmp(bk, ak)
    return 0


def version_satisfied(actual: str, operator: str | None, target: str | None, fmt: str) -> bool:
    if not actual:
        return False
    if operator is None:
        return True
    try:
        order = compare_versions(actual, target or "", fmt)
    except (ValueError, TypeError):
        return False
    if fmt == "ipk":
        # Legacy opkg < and > denote inclusive comparisons. << and >> are
        # treated strictly; this is conservative across opkg implementations.
        operator = {"<": "<=", ">": ">=", "<<": "<", ">>": ">"}.get(operator, operator)
    return {"=": order == 0, ">=": order >= 0, "<=": order <= 0,
            ">": order > 0, "<": order < 0}.get(operator, False)


def _same_family(owner: dict[str, Any], provider: dict[str, Any]) -> bool:
    return all(owner.get(key) is not None and owner.get(key) == provider.get(key) for key in _IDENTITY)


def _slot(entry: dict[str, Any]) -> tuple:
    return tuple(entry.get(key) for key in _NATIVE_IDENTITY)


def _provider_ready(name: str, operator: str | None, version: str | None, key: str,
                    ready: dict[str, Any], planned: dict[str, Any]) -> bool:
    item = ready.get(key)
    if not item or item.get("status", "built") != "built":
        return False
    if not planned.get("fingerprint") or item.get("fingerprint") != planned["fingerprint"]:
        return False
    # Integration supplies exact verified records with planned metadata merged;
    # never accept an allegedly ready provider from another output identity.
    if not _same_family(planned, item) or _slot(planned) != _slot(item):
        return False
    control = item.get("control", {})
    if control.get("Package") != name:
        return False
    arch = control.get("Architecture")
    if planned["architecture"] == "all":
        if arch not in {"all", "noarch"}:
            return False
    elif arch != planned["architecture"]:
        return False
    return version_satisfied(str(control.get("Version", "")), operator, version, planned["format"])


def dependency_failures(owner: dict[str, Any], record: dict[str, Any],
                        ready: dict[str, dict[str, Any]], expected: dict[str, dict[str, Any]]) -> list[str]:
    """Return local dependency clauses lacking exact verified compatible coverage."""
    control = record.get("control")
    fmt = owner.get("format")
    if not isinstance(control, dict) or fmt not in {"ipk", "apk"}:
        return ["missing verified dependency metadata"]
    owner_arch = owner.get("architecture")
    actual_arch = control.get("Architecture")
    arch_ok = actual_arch in {"all", "noarch"} if owner_arch == "all" else actual_arch == owner_arch
    if control.get("Package") != owner.get("package") or not control.get("Version") or not arch_ok:
        return ["missing or incompatible verified package identity"]
    value = control.get("Depends", "")
    if not isinstance(value, str):
        return ["invalid dependency metadata"]
    names = {str(item["package"]) for item in expected.values()}
    compatible = [(key, entry) for key, entry in expected.items() if _same_family(owner, entry)]
    # All native SDK slots in a universal output family must be covered. A
    # single universal provider is independent of its representative SDK.
    slots = {_slot(entry) for _, entry in compatible if entry.get("architecture") != "all"}
    failures = []
    for compound in value.split(","):
        clause = compound.strip()
        if not clause:
            continue
        alternatives = []
        malformed = False
        for arm in clause.split("|"):
            term = arm.strip()
            prefix = _LOCAL_PREFIX.match(term)
            if not prefix or prefix.group(1) not in names:
                continue  # upstream/virtual dependency, not a local provider
            if fmt == "apk":
                parsed = _APK.fullmatch(term)
                if not parsed:
                    malformed = True
                    continue
                negate, name, op, version = parsed.groups()
                if negate:
                    # APK !pkg is a conflict, not an installation dependency.
                    if "|" in clause:
                        malformed = True
                    continue
            else:
                parsed = _IPK.fullmatch(term)
                if not parsed:
                    malformed = True
                    continue
                name, op, version = parsed.groups()
            if op is not None:
                try:
                    compare_versions(version or "", version or "", fmt)
                except (ValueError, TypeError):
                    malformed = True
                    continue
            alternatives.append((name, op, version))
        if malformed:
            failures.append(f"unsupported local dependency syntax: {clause}")
            continue
        if not alternatives:
            continue
        covered = set()
        universal = False
        for name, op, version in alternatives:
            for key, planned in compatible:
                if planned["package"] != name:
                    continue
                if planned["architecture"] != "all" and owner.get("architecture") != "all" and _slot(planned) != _slot(owner):
                    continue
                if not _provider_ready(name, op, version, key, ready, planned):
                    continue
                if planned["architecture"] == "all":
                    universal = True
                else:
                    covered.add(_slot(planned))
        if universal:
            continue
        if owner.get("architecture") == "all":
            satisfied = bool(slots) and slots <= covered
        else:
            satisfied = _slot(owner) in covered
        if not satisfied:
            failures.append(f"no verified compatible provider: {clause}")
    return failures


def dependencies_satisfied(owner: dict[str, Any], record: dict[str, Any],
                           ready: dict[str, dict[str, Any]], expected: dict[str, dict[str, Any]]) -> bool:
    return not dependency_failures(owner, record, ready, expected)
