// SPDX-License-Identifier: GPL-3.0-or-later
// Shared filesystem and CLI policy for the isolated watch-page transport.
'use strict';

import * as fs from 'fs';

const REQUIRED_UID = 0;
const MAX_BODY_BYTES = 2097152;

function safe_parent(info) {
    return info?.type == 'directory' && info.uid == REQUIRED_UID && info.mode == 0700;
}

function same_inode(a, b) {
    return a && b && a.inode == b.inode &&
        a.dev?.major == b.dev?.major && a.dev?.minor == b.dev?.minor;
}

function validate_request(video, path) {
    if (type(video) != 'string' || length(video) != 11 ||
            !match(video, /^[A-Za-z0-9_-]{11}$/)) return null;
    if (type(path) != 'string' || length(path) != 55 ||
            !match(path, /^\/tmp\/sbtv-channel-[a-f0-9]{32}\/page$/)) return null;
    let dir = substr(path, 0, length(path) - 5);
    let parent = fs.lstat(dir);
    if (!safe_parent(parent)) return null;
    return { path, dir, parent };
}

function parent_matches(request) {
    let current = fs.lstat(request.dir);
    return safe_parent(current) && same_inode(request.parent, current);
}

function safe_output(info) {
    return info?.type == 'file' && info.uid == REQUIRED_UID &&
        info.mode == 0600 && info.nlink == 1;
}

function remove_owned_output(request, created) {
    // Never unlink a replacement entry or follow a replaced parent directory.
    if (created && parent_matches(request) && same_inode(created, fs.lstat(request.path)))
        return fs.unlink(request.path);
    return false;
}

export { MAX_BODY_BYTES, validate_request, parent_matches, safe_output, remove_owned_output };
