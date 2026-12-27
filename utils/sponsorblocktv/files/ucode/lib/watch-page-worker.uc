// SPDX-License-Identifier: GPL-3.0-or-later
// Compatibility helper for the legacy metadata API. Core uses its own HTTPS.
// Use the distribution's curl, not a private target-ABI module.
'use strict';

import * as fs from 'fs';
import * as policy from './watch-page-policy.uc';

const WATCH_URL = 'https://www.youtube.com/watch?v=';
const CA_FILE = '/etc/ssl/certs/ca-certificates.crt';
const CURL = '/usr/bin/curl';

function main() {
    if (length(ARGV) != 2) return 2;
    let request = policy.validate_request(ARGV[0], ARGV[1]);
    if (!request) return 2;
    if (fs.lstat(request.path)) return 1;
    let output = null, created = null, child = null;
    let result = 1, received = 0, tail = '';
    try {
        if (!policy.parent_matches(request)) return 2;
        output = fs.open(request.path, 'wxe', 0600);
        if (!output) return 1;
        created = fs.lstat(request.path);
        if (!policy.safe_output(created) || !policy.parent_matches(request))
            throw 'unsafe output';
        // No redirects or local .curlrc, no credentials or user-supplied URL.
        // The three-byte status trailer is held back from the body. Explicit
        // byte accounting also bounds older curl versions and chunked bodies.
        let argv = [CURL, '-q', '--silent', '--fail', '--proto', '=https',
            '--cacert', CA_FILE, '--connect-timeout', '4', '--max-time', '5',
            '--max-filesize', '' + policy.MAX_BODY_BYTES, '--user-agent', 'Mozilla/5.0',
            '--header', 'Accept: text/html', '--header', 'Accept-Language: en-US,en;q=0.8',
            '--header', 'Accept-Encoding: identity', '--write-out', '%{http_code}',
            '--', WATCH_URL + ARGV[0]];
        // Existing supported ucode releases accept a quoted command string.
        // Quote every argument, and exec curl so no intermediate shell remains.
        child = fs.popen('exec ' + join(' ', map(argv, arg => "'" + replace('' + arg, "'", "'\\''") + "'")), 'r');
        if (!child) throw 'curl unavailable';
        let chunk;
        while ((chunk = child.read(4096)) != null && length(chunk)) {
            let part = tail + chunk;
            let n = length(part) - 3;
            if (n <= 0) { tail = part; continue; }
            if (received + n > policy.MAX_BODY_BYTES) throw 'body limit';
            let body = substr(part, 0, n);
            if (output.write(body) != n) throw 'write failed';
            received += n;
            tail = substr(part, n);
        }
        let rc = child.close(); child = null;
        if (rc == 0 && tail == '200' && received > 0) result = 0;
    }
    catch (e) {}
    if (child) { try { child.close(); } catch (e) {} }
    if (output) { try { if (!output.close()) result = 1; } catch (e) { result = 1; } }
    if (result == 0) {
        let info = fs.lstat(request.path);
        if (!policy.parent_matches(request) || !policy.safe_output(info) || info.size != received)
            result = 1;
    }
    if (result != 0) policy.remove_owned_output(request, created);
    return result;
}

let result = 1;
try { result = main(); } catch (e) {}
exit(result);
