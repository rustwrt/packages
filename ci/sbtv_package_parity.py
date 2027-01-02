"""SponsorBlockTV-only native package metadata and payload parity gate.

Ordinary APKs may be structurally inspected unsigned; signature trust is
verified by the separate signed release/LAB gate. No package is rewritten.
"""
from __future__ import annotations
import argparse
import json
import re
from pathlib import Path

NAMES = {
    "sponsorblocktv": ("sponsorblock", "isponsorblocktv"),
    "luci-app-sponsorblocktv": ("luci-app-sponsorblock", "luci-app-isponsorblocktv"),
    "luci-i18n-sponsorblocktv-vi": ("luci-i18n-sponsorblock-vi", "luci-i18n-isponsorblocktv-vi"),
}
MAINTAINER = "Kh\u1ea3i Phan"
RECIPE_PATHS = {
    "sponsorblocktv": "utils/sponsorblocktv/Makefile",
    "luci-app-sponsorblocktv": "luci/luci-app-sponsorblocktv/Makefile",
    "luci-i18n-sponsorblocktv-vi": "luci/luci-i18n-sponsorblocktv-vi/Makefile",
}
MIN_TARGET = {
    "luci-app-sponsorblocktv": "sponsorblocktv",
    "luci-i18n-sponsorblocktv-vi": "luci-app-sponsorblocktv",
}

def recipe_expectations(root):
    """Read literal native package contract from the exact source checkout."""
    expected = {}
    for name, relative in RECIPE_PATHS.items():
        source = (Path(root) / relative).read_text(encoding="utf-8")
        def one(pattern):
            found = re.findall(pattern, source, re.MULTILINE)
            if len(found) != 1:
                raise ValueError(f"{name}: ambiguous recipe metadata")
            return found[0]
        if name == "sponsorblocktv":
            one(r"^(PKG_VERSION:=\$\(strip \$\(shell cat \$\(SPONSORBLOCKTV_PACKAGE_DIR\)/VERSION\)\))$")
            version = (Path(root) / relative).with_name("VERSION").read_text(encoding="utf-8").strip()
            if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
                raise ValueError("invalid Backend VERSION")
        else:
            version = one(r"^PKG_VERSION\s*:=\s*([0-9]+\.[0-9]+\.[0-9]+)\s*$")
        release = one(r"^PKG_RELEASE\s*:=\s*([1-9][0-9]*)\s*$")
        minimum = None
        if name in MIN_TARGET:
            target = MIN_TARGET[name]
            value = one(r"^[ \t]*EXTRA_DEPENDS\s*:=\s*" + re.escape(target)
                        + r"[ \t]+\(>=\s*([0-9]+\.[0-9]+\.[0-9]+-r[1-9][0-9]*)\)\s*$")
            minimum = (target, value)
        expected[name] = (f"{version}-r{release}", minimum)
    return expected

DEP = re.compile(r"(!?)([A-Za-z0-9_.+-]+)(?:\s*\(\s*(>=|<=|=|>|<)\s*([^()\s]+)\s*\)|(>=|<=|=|>|<)([^()\s]+))?")

def dependencies(value):
    out = {}
    for part in value.split(","):
        m = DEP.fullmatch(part.strip())
        if not m:
            raise ValueError(f"unsupported dependency syntax: {part!r}")
        neg, name, op1, ver1, op2, ver2 = m.groups()
        key = neg + name
        if key in out:
            raise ValueError(f"duplicate dependency: {key}")
        out[key] = (op1 or op2 or "", ver1 or ver2 or "")
    return out

def validate_record(record, fmt, expected):
    name = record["name"]
    if name not in NAMES or fmt not in {"ipk", "apk"}:
        raise ValueError("unsupported SponsorBlockTV format")
    fields = record["control"]
    if (fields.get("Package") != name or fields.get("Architecture") != ("all" if fmt=="ipk" else "noarch")
        or fields.get("License") != "GPL-3.0-or-later" or fields.get("Maintainer") != MAINTAINER
        or fields.get("Version") != expected[name][0]):
        raise ValueError(f"{name}: identity/license/maintainer/architecture mismatch")
    deps = dependencies(fields.get("Depends",""))
    conflicts = set(NAMES[name])
    actual = set(fields.get("Conflicts","").split(", ")) if fmt=="ipk" else {k[1:] for k in deps if k.startswith("!") and deps[k]==("","")}
    if actual != conflicts:
        raise ValueError(f"{name}: native conflict metadata mismatch")
    if any(k.startswith("!") for k in deps if fmt=="ipk") or any(k.startswith("!") and deps[k]!=("","") for k in deps):
        raise ValueError(f"{name}: noncanonical conflict dependency")
    if expected[name][1] is not None:
        target, version = expected[name][1]
        if deps.get(target) != (">=",version):
            raise ValueError(f"{name}: minimum dependency mismatch")
    payload = record["payload_manifest"]
    if not payload or set(payload) != set(record["payload_files"]):
        raise ValueError(f"{name}: missing detailed payload proof")
    native = "lib/apk/packages/" + name + ".list"
    if (native in payload) != (fmt=="apk") or any(k.startswith("lib/apk/packages/") and k!=native for k in payload):
        raise ValueError(f"{name}: unexpected native APK list")
    for path, info in payload.items():
        if (not info.get("root_owned") or info["mode"] not in (0o644,0o755)
            or not re.fullmatch("[0-9a-f]{64}",info["sha256"]) or type(info["size"]) is not int or info["size"]<0):
            raise ValueError(f"{name}: unsafe payload metadata: {path}")
    return {k:v for k,v in deps.items() if not k.startswith("!")}

def compare(ipk, apk, expected):
    ip = {r["name"]:r for r in ipk}
    ap = {r["name"]:r for r in apk}
    if set(ip)!=set(NAMES) or set(ap)!=set(NAMES) or len(ipk)!=3 or len(apk)!=3:
        raise ValueError("exactly the three SponsorBlockTV packages per format required")
    counts={}
    for name in NAMES:
        a,b=ip[name],ap[name]
        if validate_record(a,"ipk",expected) != validate_record(b,"apk",expected):
            raise ValueError(f"{name}: semantic dependency divergence")
        if a["control"]["Version"] != b["control"]["Version"]:
            raise ValueError(f"{name}: version mismatch")
        desc=lambda r:" ".join(r["control"].get("Description","").split())
        if desc(a)!=desc(b):
            raise ValueError(f"{name}: description mismatch")
        common={k:v for k,v in b["payload_manifest"].items() if k!="lib/apk/packages/"+name+".list"}
        if a["payload_manifest"]!=common:
            raise ValueError(f"{name}: payload byte/mode/ownership divergence")
        counts[name]=len(common)
    return counts

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--ipk",type=Path,required=True);p.add_argument("--apk",type=Path,required=True)
    p.add_argument("--root",type=Path,default=Path(__file__).resolve().parents[1])
    a=p.parse_args()
    print(json.dumps(compare(json.loads(a.ipk.read_text())["built"],json.loads(a.apk.read_text())["built"],recipe_expectations(a.root)),sort_keys=True))
if __name__=="__main__":
    main()
