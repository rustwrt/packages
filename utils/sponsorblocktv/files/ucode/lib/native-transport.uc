// SPDX-License-Identifier: GPL-3.0-or-later
// Select only a package-owned module whose manifest matches this running ucode process.
'use strict';

import * as fs from 'fs';

const BASE = '/usr/lib/sponsorblocktv';
const RELEASE_FILES = [ '/etc/openwrt_release', '/etc/os-release' ];
const SELF_EXE = '/proc/self/exe';
const SELF_MAPS = '/proc/self/maps';
const LIBRARY_DIRS = [ '/lib', '/usr/lib', '/lib64', '/usr/lib64' ];

let last_resolution = {
    ok: false,
    error: 'native transport has not been resolved'
};

function unquote(value) {
    if (length(value) >= 2) {
        let first = substr(value, 0, 1);
        let last = substr(value, -1, 1);
        if ((first == "'" && last == "'") || (first == '"' && last == '"'))
            return substr(value, 1, length(value) - 2);
    }
    return value;
}

function release_value(name) {
    for (let path in RELEASE_FILES) {
        let data = fs.readfile(path);
        if (!data) continue;
        for (let line in split(data, '\n')) {
            let separator = index(line, '=');
            if (separator <= 0 || substr(line, 0, separator) != name)
                continue;
            return unquote(substr(line, separator + 1));
        }
    }
    return null;
}

function canonical_arch(value) {
    return value ? replace(lc(value), /-/g, '_') : null;
}

function runtime_arch() {
    return release_value('DISTRIB_ARCH') || release_value('OPENWRT_ARCH') ||
        release_value('ARCH');
}

function runtime_elf() {
    let stream = fs.open(SELF_EXE, 'r');
    if (!stream) return null;
    let header = stream.read(6);
    stream.close();
    if (!header || length(header) != 6 || substr(header, 0, 4) != '\x7fELF')
        return null;
    let class_id = ord(substr(header, 4, 1));
    let data_id = ord(substr(header, 5, 1));
    return {
        class: class_id == 1 ? 'ELF32' : class_id == 2 ? 'ELF64' : null,
        data: data_id == 1 ? "2's complement, little endian" :
            data_id == 2 ? "2's complement, big endian" : null
    };
}

function library_present(soname) {
    for (let directory in LIBRARY_DIRS)
        if (fs.stat(directory + '/' + soname)) return true;
    return false;
}

function versioned_family_conflict(soname, maps) {
    let marker = index(soname, '.so.');
    if (marker < 0 || !maps) return false;
    let family = substr(soname, 0, marker + 4);
    return index(maps, '/' + family) >= 0 && index(maps, '/' + soname) < 0;
}

function validate_candidate(manifest_path, actual_arch, actual_elf, maps) {
    let raw = fs.readfile(manifest_path);
    if (!raw) return { ok: false, error: 'cannot read ' + manifest_path };

    let manifest;
    try { manifest = json(raw); }
    catch (e) { return { ok: false, error: 'invalid JSON: ' + manifest_path }; }

    let directory = fs.dirname(manifest_path);
    let module_path = directory + '/sponsorblocktv_uclient.so';
    if (manifest?.schema != 1 || manifest?.module != 'sponsorblocktv_uclient' ||
            manifest?.file != 'sponsorblocktv_uclient.so')
        return { ok: false, error: 'unsupported manifest: ' + manifest_path };
    if (!fs.stat(module_path))
        return { ok: false, error: 'module missing: ' + module_path };
    if (manifest?.abi?.id != fs.basename(directory))
        return { ok: false, error: 'ABI id/directory mismatch: ' + directory };
    if (!actual_arch || canonical_arch(manifest?.package_architecture) !=
            canonical_arch(actual_arch))
        return { ok: false, error: sprintf('package architecture mismatch (%s != %s)',
            manifest?.package_architecture, actual_arch) };
    if (!actual_elf || manifest?.elf?.class != actual_elf.class ||
            manifest?.elf?.data != actual_elf.data)
        return { ok: false, error: 'ELF class/endianness mismatch: ' + directory };

    let needed = manifest?.abi?.needed;
    if (type(needed) != 'array' || !length(needed))
        return { ok: false, error: 'empty DT_NEEDED manifest: ' + directory };
    for (let soname in needed) {
        if (type(soname) != 'string' || !length(soname))
            return { ok: false, error: 'invalid DT_NEEDED entry: ' + directory };
        if (!library_present(soname))
            return { ok: false, error: 'required library unavailable: ' + soname };
        // When the ucode process already mapped a version of this library
        // family, the module must require that exact SONAME.
        if (versioned_family_conflict(soname, maps))
            return { ok: false, error: 'loaded library ABI conflicts with ' + soname };
    }

    return {
        ok: true,
        search: directory + '/*.so',
        module: module_path,
        manifest: manifest
    };
}

function resolve_native_module() {
    let arch = runtime_arch();
    if (!arch)
        return { ok: false, error: 'cannot determine OpenWrt package architecture safely' };

    let elf = runtime_elf();
    if (!elf?.class || !elf?.data)
        return { ok: false, error: 'cannot determine running ucode ELF class/endianness' };

    let maps = fs.readfile(SELF_MAPS);
    if (!maps)
        return { ok: false, error: 'cannot inspect loaded native library ABIs' };

    let manifests = fs.glob(BASE + '/abi/*/module.json') || [];
    if (!length(manifests))
        return { ok: false, error: 'no packaged native ABI manifests found' };

    let compatible = [];
    let rejected = [];
    for (let path in manifests) {
        let result = validate_candidate(path, arch, elf, maps);
        if (result.ok) push(compatible, result);
        else push(rejected, fs.basename(fs.dirname(path)) + ': ' + result.error);
    }

    if (length(compatible) == 1) return compatible[0];
    if (length(compatible) > 1)
        return { ok: false, error: 'multiple native ABI modules match; refusing ambiguous load' };
    return {
        ok: false,
        error: 'no safe native ABI module for ' + arch + ' (' +
            join('; ', rejected) + ')'
    };
}

function selected_native_search() {
    last_resolution = resolve_native_module();
    return last_resolution.ok ? last_resolution.search : null;
}

function native_status() {
    return last_resolution;
}

function load_transport() {
    let search = selected_native_search();
    if (!search) return null;

    let previous = REQUIRE_SEARCH_PATH;
    let transport = null;
    REQUIRE_SEARCH_PATH = [ search ];
    try { transport = require('sponsorblocktv_uclient'); }
    catch (e) {
        last_resolution = {
            ok: false,
            error: 'ucode rejected selected native module: ' + e
        };
    }
    REQUIRE_SEARCH_PATH = previous;
    return transport;
}

export { resolve_native_module, selected_native_search, native_status, load_transport };
