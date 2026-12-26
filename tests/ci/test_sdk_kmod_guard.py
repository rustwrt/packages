from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "ci"))
from sdk_kmod_guard import (UnsafeCandidate, check_config, explicit_n_config, kernel_identity,
                            neutralize_hidden_kmod_defaults, prove)

# Exact upstream SDK filter_deps functions used in the lab; here only a
# tiny generated fixture, not a mock of their condition evaluation.
NATIVE = """PARENL :=(
PARENR :=)

dep_split=$(subst :,$(space),$(1))
dep_rem=$(subst !,,$(subst $(strip $(PARENL)),,$(subst $(strip $(PARENR)),,$(word 1,$(call dep_split,$(1))))))
dep_and=dep_and_res:=$$(and $(subst $(space),$(comma),$(foreach cond,$(subst &&, ,$(1)),$$(CONFIG_$(cond)))))
dep_confvar=$(strip $(foreach cond,$(subst ||, ,$(call dep_rem,$(1))),$(eval $(call dep_and,$(cond)))$(dep_and_res)))
dep_pos=$(if $(call dep_confvar,$(1)),$(call dep_val,$(1)))
dep_neg=$(if $(call dep_confvar,$(1)),,$(call dep_val,$(1)))
dep_if=$(if $(findstring !,$(1)),$(call dep_neg,$(1)),$(call dep_pos,$(1)))
dep_val=$(word 2,$(call dep_split,$(1)))
strip_deps=$(strip $(subst +,,$(filter-out @%,$(1))))
filter_deps=$(foreach dep,$(call strip_deps,$(1)),$(if $(findstring :,$(dep)),$(call dep_if,$(dep)),$(dep)))

define AddDependency
endef
"""
BASE = """CONFIG_PACKAGE_root=m
CONFIG_PACKAGE_kmod-fixed=y
CONFIG_PACKAGE_kmod-required=m
CONFIG_PACKAGE_kmod-unused=m
CONFIG_FEATURE=y
CONFIG_USE_APK=y
"""
CAND = BASE.replace("CONFIG_PACKAGE_kmod-unused=m", "# CONFIG_PACKAGE_kmod-unused is not set")
META = """Source-Makefile: package/root/Makefile
Package: root
Depends: +FEATURE:kmod-required
Provides:
Package: kmod-fixed
Depends:
Provides:
Package: kmod-required
Depends: kmod-fixed
Provides: virtual-a
Package: kmod-unused
Depends:
Provides:
"""
DAG = """$(curdir)/feeds/rustwrt/root/compile += $(curdir)/kernel/linux/compile
$(curdir)/kernel/linux/compile += $(curdir)/toolchain/compile
$(curdir)/toolchain/compile :=
$(curdir)/feeds/rustwrt/root/variants += base
"""


class ConfigTests(unittest.TestCase):
    def test_neutralize_only_module_defaults(self):
        s = "config PACKAGE_kmod-x\n\ttristate\n\tdefault m\n\nconfig PACKAGE_kmod-y\n\tbool\n\tdefault y\n\nconfig PACKAGE-other\n\ttristate\n\tdefault m\n"
        proposed, names = neutralize_hidden_kmod_defaults(s)
        self.assertEqual(names, {"kmod-x"})
        self.assertEqual(proposed, s.replace("PACKAGE_kmod-x\n\ttristate\n\tdefault m", "PACKAGE_kmod-x\n\ttristate\n\tdefault n"))
        self.assertEqual(explicit_n_config(BASE, {"kmod-fixed", "kmod-unused"}), CAND)

    def test_unknown_or_duplicate_hidden_blocks(self):
        normal = "config PACKAGE_kmod-x\n\ttristate\n\tdefault m\n\n"
        for s in (normal + normal, normal + "config PACKAGE_kmod-y\n\ttristate \"visible\"\n\tdefault m\n", normal.replace("tristate", "bool"), normal + "\tdefault y\n"):
            with self.assertRaises(UnsafeCandidate):
                neutralize_hidden_kmod_defaults(s)

    def test_config_guard(self):
        check_config(BASE, CAND, ["root"])
        for bad in (CAND.replace("CONFIG_FEATURE=y", "# CONFIG_FEATURE is not set"),
                    CAND.replace("CONFIG_PACKAGE_kmod-fixed=y", "CONFIG_PACKAGE_kmod-fixed=m"),
                    CAND + "CONFIG_PACKAGE_kmod-new=m\n",
                    CAND + "CONFIG_PACKAGE_root=m\n",
                    CAND.replace("CONFIG_PACKAGE_root=m", "# CONFIG_PACKAGE_root is not set"), BASE):
            with self.assertRaises(UnsafeCandidate):
                check_config(BASE, bad, ["root"])


class ProofTests(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.sdk = Path(t.name)
        (self.sdk / "include").mkdir()
        (self.sdk / "include/package-pack.mk").write_text(NATIVE)
        self.hidden = self.sdk / "Config-build.in"
        self.hidden.write_text("config PACKAGE_kmod-unused\n\ttristate\n\tdefault m\n\nconfig PACKAGE_kmod-required\n\ttristate\n\tdefault m\n")
        self.b = self.sdk / "b.config"
        self.c = self.sdk / "c.config"
        self.mb, self.mc = self.sdk / "mb", self.sdk / "mc"
        self.db, self.dc = self.sdk / "db", self.sdk / "dc"
        self.kb, self.kc = self.sdk / "kb", self.sdk / "kc"
        for d in (self.kb, self.kc):
            for name in (".config", "Module.symvers", "modules.builtin", "include/config/kernel.release",
                         "include/generated/autoconf.h", "include/generated/utsrelease.h", "drivers/f.ko"):
                p = d / name
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(f"fixture {name}")
        self.b.write_text(BASE)
        self.c.write_text(CAND)
        self.set_meta(META)
        self.set_dag(DAG)

    def set_meta(self, text):
        self.mb.write_text(text)
        self.mc.write_text(text)

    def set_dag(self, text):
        self.db.write_text(text)
        self.dc.write_text(text)

    def prove(self):
        return prove(self.sdk, self.b, self.c, self.mb, self.mc, self.db, self.dc,
                     ["root"], self.kb, self.kc, base_hidden_config=self.hidden)

    def test_positive_native_proof(self):
        result = self.prove()
        self.assertEqual(result["result"], "configuration-proof-only")
        self.assertEqual((result["baseline_kmods"], result["candidate_kmods"]), (3, 2))
        self.assertEqual((result["dag_nodes"], result["dag_edges"]), (3, 2))
        self.assertEqual(result["frozen_kernel_files"], 7)

    def test_runtime_dep_missing(self):
        self.c.write_text(CAND.replace("CONFIG_PACKAGE_kmod-required=m", "# CONFIG_PACKAGE_kmod-required is not set"))
        with self.assertRaisesRegex(UnsafeCandidate, "missing/ambiguous active dependency"):
            self.prove()

    def test_runtime_dep_changed_after_removal(self):
        self.set_meta(META.replace("+FEATURE:kmod-required", "+FEATURE:kmod-required +PACKAGE_kmod-unused:kmod-unused"))
        with self.assertRaisesRegex(UnsafeCandidate, "retained package runtime dependencies differ"):
            self.prove()

    def test_provider_ambiguous(self):
        self.set_meta(META.replace("+FEATURE:kmod-required", "+FEATURE:virtual-a").replace("Package: kmod-fixed\nDepends:\nProvides:", "Package: kmod-fixed\nDepends:\nProvides: virtual-a"))
        with self.assertRaisesRegex(UnsafeCandidate, "missing/ambiguous active dependency"):
            self.prove()

    def test_exact_name_and_alias_provider_ambiguous(self):
        self.set_meta(META.replace("Package: kmod-fixed\nDepends:\nProvides:", "Package: kmod-fixed\nDepends:\nProvides: kmod-required"))
        with self.assertRaisesRegex(UnsafeCandidate, "missing/ambiguous active dependency"):
            self.prove()

    def test_keep_build_dag_edges(self):
        self.set_dag(DAG + "$(curdir)/feeds/rustwrt/root/compile += $(if $(CONFIG_PACKAGE_kmod-unused),$(curdir)/foo/compile)\n$(curdir)/foo/compile :=\n")
        with self.assertRaisesRegex(UnsafeCandidate, "reachable native build DAG/variants differ"):
            self.prove()

    def test_keep_recipe_variant(self):
        self.set_dag(DAG + "$(curdir)/feeds/rustwrt/root/variants += $(if $(CONFIG_PACKAGE_kmod-unused),extra)\n")
        with self.assertRaisesRegex(UnsafeCandidate, "reachable native build DAG/variants differ"):
            self.prove()

    def test_metadata_changed(self):
        self.mc.write_text(META + "Version: changed\n")
        with self.assertRaisesRegex(UnsafeCandidate, "raw SDK package metadata differs"):
            self.prove()

    def test_kernel_changed(self):
        (self.kc / "drivers/f.ko").write_bytes(b"changed")
        with self.assertRaisesRegex(UnsafeCandidate, "SDK kernel ABI/config/module bytes differ"):
            self.prove()

    def test_missing_module_metadata(self):
        self.set_meta(META.replace("Package: kmod-fixed\nDepends:\nProvides:\n", ""))
        with self.assertRaisesRegex(UnsafeCandidate, "selected package missing metadata/default proof"):
            self.prove()

    def test_invalid_kmod_values(self):
        self.c.write_text(CAND.replace("# CONFIG_PACKAGE_kmod-unused is not set", 'CONFIG_PACKAGE_kmod-unused="bad"'))
        with self.assertRaisesRegex(UnsafeCandidate, "invalid Kmod config value"):
            self.prove()

    def test_explicit_root_metadata_required(self):
        self.set_meta(META.replace("Package: root\nDepends: +FEATURE:kmod-required\nProvides:\n", ""))
        with self.assertRaisesRegex(UnsafeCandidate, "explicit package root"):
            self.prove()

    def test_missing_fields(self):
        self.set_meta(META.replace("Provides: virtual-a\n", ""))
        with self.assertRaisesRegex(UnsafeCandidate, "incomplete Depends/Provides"):
            self.prove()

    def test_only_proven_hidden_non_kmod_may_be_omitted(self):
        for config in (self.b, self.c):
            config.write_text(config.read_text() + "CONFIG_PACKAGE_sdk-hidden=y\n")
        with self.assertRaisesRegex(UnsafeCandidate, "selected package missing metadata/default proof"):
            self.prove()
        self.hidden.write_text(self.hidden.read_text() + "\nconfig PACKAGE_sdk-hidden\n\tbool\n\tdefault y\n")
        self.assertEqual(self.prove()["hidden_sdk_defaults_without_metadata"], 1)

    def test_alias_kernel_path(self):
        self.kc = self.kb
        with self.assertRaisesRegex(UnsafeCandidate, "kernel snapshot paths alias"):
            self.prove()

    def test_compressed_module_layout(self):
        (self.kc / "drivers/x.ko.zst").write_bytes(b"module")
        with self.assertRaisesRegex(UnsafeCandidate, "unsupported compressed"):
            self.prove()

    def test_vermagic_changed(self):
        (self.kb / ".vermagic").write_text("old")
        (self.kc / ".vermagic").write_text("new")
        with self.assertRaisesRegex(UnsafeCandidate, "kernel ABI/config/module bytes differ"):
            self.prove()

    def test_make_injection_rejected(self):
        for extra in ("-include /etc/passwd", "sinclude /etc/passwd",
                      "$(curdir)/feeds/rustwrt/root/compile += ${shell touch bad}",
                      "$(curdir)/feeds/rustwrt/root/compile += $(file >bad,1)"):
            self.set_dag(DAG + extra + "\n")
            with self.assertRaisesRegex(UnsafeCandidate, "unfamiliar generated SDK dependency"):
                self.prove()
        self.assertFalse((self.sdk / "bad").exists())

    def test_make_env_injection_removed(self):
        bad = self.sdk / "bad.mk"
        bad.write_text("$(file >bad,executed)\n")
        with patch.dict(os.environ, {"MAKEFLAGS":"--eval=$(file >bad,evil)", "MAKEFILES":str(bad),
                                    "GNUMAKEFLAGS":"--eval=$(file >bad,evil)"}):
            self.prove()
        self.assertFalse((self.sdk / "bad").exists())

    def test_unfamiliar_make_expression(self):
        self.set_meta(META.replace("+FEATURE:kmod-required", "$(shell false)"))
        with self.assertRaisesRegex(UnsafeCandidate, "unfamiliar dependency expression"):
            self.prove()


if __name__ == "__main__":
    unittest.main()
