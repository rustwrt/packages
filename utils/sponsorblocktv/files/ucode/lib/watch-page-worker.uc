// SPDX-License-Identifier: GPL-3.0-or-later
// Internal worker; launched only by sponsorblocktv-watch-page.
'use strict';

import * as fs from 'fs';
import * as policy from './watch-page-policy.uc';

const WATCH_URL = 'https://www.youtube.com/watch?v=';
const CA_FILE = '/etc/ssl/certs/ca-certificates.crt';
const NATIVE_SEARCH = '/usr/lib/sponsorblocktv/*.so';
const NETWORK_TIMEOUT_MS = 5000;

function load_transport() {
    // require() accepts module names, not absolute .so paths. Restrict this
    // lookup to the package's private, patched HTTP module with no fallback.
    let previous = REQUIRE_SEARCH_PATH;
    let transport = null;
    REQUIRE_SEARCH_PATH = [NATIVE_SEARCH];
    try { transport = require('sponsorblocktv_uclient'); }
    catch (e) {}
    REQUIRE_SEARCH_PATH = previous;
    return transport;
}

function main() {
    if (length(ARGV) != 2) return 2;
    let request = policy.validate_request(ARGV[0], ARGV[1]);
    if (!request) return 2;
    if (fs.lstat(request.path)) return 1;

    let uloop = require('uloop');
    let transport = load_transport();
    if (!transport || !uloop.init()) return 1;

    let client = null, output = null, created = null, deadline = null;
    let complete = false, result = 1, received = 0, headers_ok = false, expires = 0;

    function monotonic_ms() {
        let now = clock(true);
        return now[0] * 1000 + int(now[1] / 1000000);
    }

    function expired() { return monotonic_ms() >= expires; }

    function finish(code) {
        if (complete) return;
        complete = true;
        result = code;
        if (deadline) deadline.cancel();
        uloop.end();
    }

    try {
        if (!policy.parent_matches(request)) return 2;
        // O_CREAT|O_EXCL refuses every existing leaf, including symlinks;
        // the root-owned 0700 parent cannot be replaced by an unprivileged user.
        output = fs.open(request.path, 'wxe', 0600);
        if (!output) return 1;
        created = fs.lstat(request.path);
        if (!policy.safe_output(created) || !policy.parent_matches(request))
            finish(1);

        if (!complete) {
            expires = monotonic_ms() + NETWORK_TIMEOUT_MS;
            deadline = uloop.timer(NETWORK_TIMEOUT_MS, () => finish(1));
            if (!deadline) finish(1);
            if (!complete) client = transport.new(WATCH_URL + ARGV[0], null, {
                header_done: function() {
                    if (complete) return;
                    try {
                        // Never invoke redirect(): a response from any other
                        // URL, including a 3xx redirect, is not accepted.
                        headers_ok = !expired() && this.status()?.status == 200;
                        if (!headers_ok) finish(1);
                    }
                    catch (e) { finish(1); }
                },
                data_read: function() {
                    if (complete) return;
                    try {
                        if (!headers_ok || expired()) { finish(1); return; }
                        let chunk;
                        // Old OpenWrt uclient bindings have a 4096-byte read
                        // buffer. Stream bounded chunks directly to the file.
                        while (!complete && (chunk = this.read(4096)) != null && length(chunk)) {
                            if (expired() || received + length(chunk) > policy.MAX_BODY_BYTES ||
                                    output.write(chunk) != length(chunk)) {
                                finish(1);
                                return;
                            }
                            received += length(chunk);
                        }
                    }
                    catch (e) { finish(1); }
                },
                data_eof: function() {
                    if (complete) return;
                    try {
                        let status = this.status();
                        // data_eof distinguishes a complete response from a
                        // connection closed before its advertised body ended.
                        finish(!expired() && headers_ok && status?.status == 200 &&
                            status.data_eof && received > 0 ? 0 : 1);
                    }
                    catch (e) { finish(1); }
                },
                error: function() { finish(1); }
            });
            if (!complete && (!client || expired() ||
                    !client.ssl_init({ verify: true, ca_files: [CA_FILE] })))
                finish(1);
            if (!complete) {
                client.set_timeout(NETWORK_TIMEOUT_MS);
                // Native DNS resolution is synchronous. Refuse to send once
                // the deadline has elapsed; the supervisor also caps DNS.
                if (expired() || !client.connect() || expired() || !client.request('GET', { headers: {
                    'User-Agent': 'Mozilla/5.0',
                    'Accept': 'text/html',
                    'Accept-Language': 'en-US,en;q=0.8',
                    'Accept-Encoding': 'identity'
                } })) finish(1);
            }
        }
        if (!complete) uloop.run();
        if (!complete) finish(1);
    }
    catch (e) { finish(1); }

    // Do not dispose native clients inside their callbacks. The worker owns
    // just one connection; process exit also reclaims old binding TLS state.
    if (client) {
        try { client.disconnect(); }
        catch (e) { result = 1; }
    }
    if (output) {
        try { if (!output.close()) result = 1; }
        catch (e) { result = 1; }
        output = null;
    }
    if (result == 0) {
        let info = fs.lstat(request.path);
        if (!policy.parent_matches(request) || !policy.safe_output(info) ||
                info.size != received) result = 1;
    }
    if (result != 0) policy.remove_owned_output(request, created);
    return result;
}

let result = 1;
try { result = main(); }
catch (e) {}
exit(result);
