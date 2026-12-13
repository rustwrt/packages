# Native Cast bridge integration checks

Prepare a host Rust/Cargo toolchain, C compiler, pkg-config and OpenSSL development files. Run `cargo fetch --locked` in `../rust` once if the dependency cache is empty. Python 3 is used for the independent test harness, not by the installed runtime. The watch-page helper also uses ucode since 0.2.0-dev; its HTTPS regression harness additionally needs the private native module built for the test host.

From any directory:

```sh
sh path/to/packages/utils/sponsorblocktv/tests/rust-bridge-check.sh
```

The script builds a **host-native** binary, executes Rust tests, runs CLI integration against a TLS receiver on `127.0.0.1:8009`, and runs the existing Python/LuCI/config/packaging regressions. It does not run the historical `test-all.py` script, which contains router SSH operations.

The process-level fixture has an independent minimal Cast Protobuf encoder/decoder. It checks actual binary output and receiver messages rather than loading the old Python bridge. If `ucode` is on PATH with fs/digest support, it additionally runs the existing `cast/client.uc` consumer; only the bridge executable path is redirected in a disposable copy of the module tree.

To use an existing native binary:

```sh
SBTV_RUST_BRIDGE=/absolute/path/sponsorblocktv-cast-bridge \
  python3 -B utils/sponsorblocktv/tests/rust-bridge-contract.py -v
```

`--binary` and `--ucode` can also specify test tools explicitly. An unavailable test port or missing ucode interpreter is reported as a skip. No TV, LAN discovery, YouTube request or production configuration mutation is involved.

The migrated Python LAN/discovery tests invoke the binary's `lan::tests` and `scan::tests` Cargo filters and reject a filter matching zero tests. Their coverage lives in the Rust code now; Python no longer evaluates implementation fragments extracted from the removed bridge.

## Recorded r3 sandbox verification

- Process CLI and ucode consumer: **9/9 passed**.
- Existing Python suite after migration: **75/75 passed** (including the actual Rust LAN/discovery filters).
- Original host ucode suite: **57 passed, 1 failed**. The failure is the existing `whitelist_html_r57.uc` test because its expected `development/sponsorblocktv/build/r57-watch-fixtures` directory is absent. This is an external saved-HTML fixture prerequisite, not a Cast bridge failure; no fixture was fabricated to turn it green.
- Existing mDNS multicast test remains environment-dependent; sandbox interface enumeration is restricted, so it is not counted as a passing live discovery test.

Logs for this integration run are collected by the coordinating build report. The standalone fixture `development/sponsorblocktv/tests/cast_receiver.py` was also migrated to an independent wire codec and no longer needs PyChromecast installed.

## Watch-page checks in 0.2.0-dev

`development/sponsorblocktv/tests/test_watch_page.py` uses a real local TLS
server and a host build of `native/sponsorblocktv_uclient.so`. Set
`SBTV_WATCH_NATIVE` to that module, put the matching ucode on PATH and provide
its shared libraries through the normal loader configuration. It exercises
the production helper through disposable copies with only fixture endpoint,
CA, interpreter/module paths and the expected UID adapted to the test host.
The unmodified root-ownership policy is checked separately. No test override
or arbitrary URL option is installed in the production helper. Results and
the distinction between host, QEMU and real-device coverage belong to the 0.2.0-dev
build report; the r3 counts above are historical evidence, not a 0.2.0-dev rerun.
