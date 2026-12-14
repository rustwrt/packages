# Private watch-page HTTP module

`sponsorblocktv_uclient.so` is used only by the isolated ucode watch-page
worker. It embeds the necessary HTTP client sources and ucode binding from
OpenWrt uclient; it neither installs nor links a replacement `libuclient.so`.
The global uclient module used by Lounge and other packages is unchanged.

The source baseline is OpenWrt uclient commit
`88ae8f208dd313f69e268234f7db55956aef1cb9`, matching OpenWrt 24.10.5.
`UPSTREAM.json` records original source URLs and SHA-256 hashes, selected
binding backports, and local changes. Each upstream file retains its ISC
license notice; see `LICENSE.ISC`.

## Why a private module is needed

The upstream parser waits for a complete header line while its stream normally
holds only 4096 unread bytes. A longer line can fill that buffer and prevent
further progress. The private module allows up to **65,536 total response header
bytes**, counting the status line, field lines, and final blank line. A single
bounded 65,537-byte read buffer permits the parser to reject the first byte over
that limit. Both plaintext HTTP and the decrypted HTTPS stream use this bound.
An oversized or unterminated header block reports native error code `6` instead
of waiting for the stream to make progress. Body size and process deadlines are
enforced separately by the ucode worker and supervisor.

Selected upstream binding fixes clamp each native read to its 4096-byte C
buffer, release TLS contexts and callback references, and avoid clearing an
unrelated callback registry slot. Local cleanup cancels native timers before
freeing a client and initializes/resets socket descriptors to `-1`. The binding
uses private resource and registry names.

HTTPS requests remain pending until the TLS connection callback confirms a
successful handshake, no certificate verification error, and the expected peer
hostname. Before that point, no HTTP bytes are placed in the TLS write queue.
This ordering also protects OpenWrt 24.10 backends which would otherwise flush
previously queued request data after reporting a hostname mismatch. Certificate
chain validation remains enabled through the TLS context. The code does not
require the optional `valid_cert` status flag because the older mbedTLS backend
does not set it even after successful validation.

The owned `peer_cn` is installed before `init_fd()`: a fast TLS handshake can
complete synchronously inside that call. Setting the identity afterward can
reject a valid certificate before `request()` even starts. The private code
initializes the public field directly because OpenWrt 24.10's mbedTLS
`set_peer_cn()` requires an already allocated TLS session. All supported
backends own and free the field; the same `server_name` configures mbedTLS's
hostname during initialization. Failed session initialization is checked and
its partially allocated identity is cleaned up.

The private binding accepts only bodyless `GET` requests. Other methods,
`post_data`, and `get_post_data` callbacks are rejected. Native header and data
write paths additionally guard against writing before the TLS callback releases
the request. This is the complete HTTP surface required by the watch-page
worker; it is not a general HTTP replacement for other applications.

## Build and install

The package recipe builds this directory with its target compiler and ordinary
OpenWrt target flags:

```make
$(MAKE) -C $(PKG_BUILD_DIR)/native \
    CC="$(TARGET_CC)" \
    CPPFLAGS="$(TARGET_CPPFLAGS) -I$(STAGING_DIR)/usr/include" \
    CFLAGS="$(TARGET_CFLAGS)" \
    LDFLAGS="$(TARGET_LDFLAGS) -L$(STAGING_DIR)/usr/lib -Wl,-rpath-link,$(STAGING_DIR)/usr/lib"
```

The output is `sponsorblocktv_uclient.so`. `OUT_DIR` can select a separate output
directory for testing. Required development headers come from libucode, libubox
and ustream-ssl; the OpenWrt recipe therefore includes `ustream-ssl` as a build
dependency. The module links libucode and libubox and uses the already installed
`libustream-ssl.so` backend for TLS. It does not select or replace the router's
OpenSSL, mbedTLS or wolfSSL ustream backend.

`module.map` makes the embedded client symbols local. The only exported module
API is `uc_module_entry`; toolchains may also emit their standard `_init`,
`_fini` runtime hooks and `.init` section symbol. No `uclient_*` symbol is exported and no `libuclient.so`
dependency is introduced.

Private modules are installed below
`/usr/lib/sponsorblocktv/abi/<abi>/sponsorblocktv_uclient.so`. The
`sponsorblocktv-select-native` command probes package-owned candidates and
atomically points `/usr/lib/sponsorblocktv/sponsorblocktv_uclient.so` at the
compatible module. Since ucode `require()` takes module names rather than
absolute filenames, the worker temporarily restricts `REQUIRE_SEARCH_PATH` to
`/usr/lib/sponsorblocktv/*.so` while requiring `sponsorblocktv_uclient`, then
restores its normal search path. The module uses
the normal uclient connection/read callbacks with the `GET` restriction above
and exposes `max_header_bytes = 65536` as information, not a configurable limit.

## Validation scope

Native fixture checks cover a 5100-byte header block, exactly 65,536 header
bytes, a one-byte overflow, excessive cumulative small headers, an unterminated
large header, fragmented chunked transfer, and a large read argument. The
watch-page test suite additionally exercises the actual ucode worker's TLS,
body limit, timeout and file-creation behavior. A certificate trusted by the
fixture CA but issued for a different DNS name must fail before the server
receives any HTTP request. These local fixtures are independent of YouTube's
changing public responses.

`tests/tls-order.c` deterministically exercises six native TLS setup paths:
synchronous and deferred successful verification, synchronous and deferred
hostname rejection, a certificate error followed by a connection callback, and
session allocation failure. Its fake TLS backend finishes inside `init_fd()`
where requested, so the startup race does not depend on network timing. The
test uses only a local loopback listener and verifies that no HTTP write occurs
before successful validation. From this directory, with the appropriate
libubox/ustream development include and library paths in the compiler flags:

```sh
cc $CPPFLAGS $CFLAGS -std=gnu99 -Wno-unused-parameter \
    tests/tls-order.c uclient.c uclient-utils.c \
    $LDFLAGS -lubox -ldl -o /tmp/sponsorblocktv-tls-order
/tmp/sponsorblocktv-tls-order
```

The test is development-only and is not installed on the router. A separate
real-TLS scheduling fixture reproduced the old startup rejection with a trusted
certificate while `peer_cn` was still unset; the corrected module completed
100 consecutive exact-2-MiB responses with synchronous handshake completion
forced. This was an identity-initialization race, not a change to body or EOF
validation; the body cap and existing deadlines remain unchanged.
