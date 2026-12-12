"""Lightweight discovery, Cast handoff and startup deadline regressions."""
import ast
import builtins
import contextlib
import io
import json
import os
import runpy
import sys
import threading
import types
import unittest
from pathlib import Path
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / "../../utils/sponsorblocktv/files/ucode/sponsorblocktv-cast-bridge"


class DiscoveryBudgetTests(unittest.TestCase):
    def run_discovery(self, startup=0, receiver=False, signal="add",
                      import_delay=0, ready=False, no_lan=False):
        clock = types.SimpleNamespace(now=0.0)
        state = {"cast_imports": 0, "pools": 0, "probe_cancelled": 0, "closed": 0}
        fake_time = types.ModuleType("time")
        fake_time.monotonic = lambda: clock.now
        def sleep(seconds):
            clock.now += seconds
        fake_time.sleep = sleep
        info = types.SimpleNamespace(services={"mdns"}, friendly_name="Fixture TV",
                                     model_name="Fixture", manufacturer="Fixture",
                                     host="192.0.2.12", port=8009)
        class Browser:
            def __init__(self, *args):
                self._services_lock = threading.Lock()
                self.devices = {"fixture": info} if receiver else {}
            def start_discovery(self):
                pass
            def stop_discovery(self):
                state["closed"] += 1
                sleep(1)
        class Probe:
            def __init__(self, zc, service_type, listener):
                state["service_type"] = service_type
                if receiver:
                    kind = "_airplay._tcp.local." if signal == "airplay" else service_type
                    fn = listener.update_service if signal == "update" else listener.add_service
                    fn(zc, kind, "Fixture." + kind)
            def cancel(self):
                state["probe_cancelled"] += 1
        class ZC:
            def __init__(self, **kwargs):
                pass
            def close(self):
                state["closed"] += 1
                sleep(1)
        class Future:
            def done(self):
                return ready
            def result(self):
                return {"screen_id": "fixture-screen", "name": "Fixture TV"}
        class Pool:
            def __init__(self, **kwargs):
                state["pools"] += 1
            def submit(self, *args):
                return Future()
            def shutdown(self, **kwargs):
                pass
        cast = types.ModuleType("pychromecast")
        discovery = types.ModuleType("pychromecast.discovery")
        discovery.CastBrowser = Browser
        discovery.SimpleCastListener = lambda: None
        zeroconf = types.ModuleType("zeroconf")
        zeroconf.Zeroconf = ZC
        zeroconf.IPVersion = types.SimpleNamespace(All=1, V4Only=2)
        zeroconf.ServiceBrowser = Probe
        zeroconf.ServiceListener = object
        concurrent = types.ModuleType("concurrent")
        futures = types.ModuleType("concurrent.futures")
        futures.ThreadPoolExecutor = Pool
        concurrent.futures = futures
        def interfaces():
            sleep(startup)
            return ([], False) if no_lan else (["192.0.2.1"], False)
        def cast_module():
            state["cast_imports"] += 1
            sleep(import_delay)
            return cast
        node = next(n for n in ast.parse(SOURCE.read_text(encoding="utf-8")).body
                    if isinstance(n, ast.FunctionDef) and n.name == "cmd_discover")
        ns = {"Path": Path, "json": json, "_available_memory": lambda: 65536,
              "_lan_interfaces": interfaces, "_cast_module": cast_module}
        modules = {"time": fake_time, "concurrent": concurrent,
                   "concurrent.futures": futures, "pychromecast": cast,
                   "pychromecast.discovery": discovery, "zeroconf": zeroconf}
        with patch.dict("sys.modules", modules):
            exec(compile(ast.Module(body=[node], type_ignores=[]), str(SOURCE), "exec"), ns)
            result = ns["cmd_discover"]()
        return clock.now, result, state

    def test_empty_lan_keeps_full_listening_window_without_cast_stack(self):
        elapsed, result, state = self.run_discovery()
        self.assertGreaterEqual(elapsed, 16)
        self.assertLess(elapsed, 17)
        self.assertEqual(result, {"devices": [], "unpaired": []})
        self.assertEqual(state["cast_imports"], 0)
        self.assertEqual(state["pools"], 0)
        self.assertEqual(state["probe_cancelled"], 1)
        self.assertEqual(state["closed"], 1)

    def test_slow_startup_is_included_in_budget(self):
        elapsed, result, state = self.run_discovery(startup=16)
        self.assertLess(elapsed, 25)
        self.assertEqual(result, {"devices": [], "unpaired": []})
        self.assertEqual(state["cast_imports"], 0)

    def test_pending_query_retains_candidate_at_deadline(self):
        elapsed, result, state = self.run_discovery(receiver=True, import_delay=16)
        self.assertLess(elapsed, 25)
        self.assertEqual(result["devices"], [])
        self.assertEqual(result["unpaired"][0]["host"], "192.0.2.12")
        self.assertEqual(state["cast_imports"], 1)
        self.assertEqual(state["pools"], 1)
        self.assertEqual(state["probe_cancelled"], 1)

    def test_cast_update_hands_off_to_full_discovery(self):
        _, result, state = self.run_discovery(receiver=True, signal="update", ready=True)
        self.assertEqual(result["devices"][0]["screen_id"], "fixture-screen")
        self.assertEqual(result["devices"][0]["source"], "Cast")
        self.assertEqual(result["unpaired"], [])
        self.assertEqual(state["cast_imports"], 1)

    def test_airplay_does_not_load_cast_stack(self):
        _, result, state = self.run_discovery(receiver=True, signal="airplay")
        self.assertEqual(result, {"devices": [], "unpaired": []})
        self.assertEqual(state["cast_imports"], 0)

    def test_no_lan_exits_without_browser_or_heavy_imports(self):
        _, result, state = self.run_discovery(no_lan=True)
        self.assertEqual(result, {"error": "no_active_lan_interface"})
        self.assertEqual(state["cast_imports"], 0)
        self.assertNotIn("service_type", state)


class LightweightEntryPointTests(unittest.TestCase):
    def test_interfaces_does_not_import_google_or_pychromecast(self):
        original_import = builtins.__import__
        def guarded(name, *args, **kwargs):
            if name.split(".")[0] in {"google", "pychromecast"}:
                raise AssertionError("Heavy Cast import on lightweight path: " + name)
            return original_import(name, *args, **kwargs)
        with patch.object(sys, "path", list(sys.path)), \
             patch.object(sys, "dont_write_bytecode", True), \
             patch.dict(os.environ), patch.object(builtins, "__import__", guarded):
            ns = runpy.run_path(str(SOURCE), run_name="bridge_fixture")
            ns["main"].__globals__["_lan_statuses"] = lambda: []
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.assertEqual(ns["main"](["bridge", "interfaces"]), 0)
            self.assertEqual(json.loads(output.getvalue()), {"ipv4": []})


if __name__ == "__main__":
    unittest.main()
