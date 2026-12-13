// SPDX-License-Identifier: GPL-3.0-or-later
use crate::{lan::LanInfo, scan};
use rustwrt_cast_core::{probe, QueryMode, Result};
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions}, io::{self, Write},
    net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs},
    path::Path, sync::{mpsc, Arc}, thread, time::{Duration, Instant},
};
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

const OUTSIDE_LAN: &str = "Receiver is outside the active LAN";
const MAX_SNAPSHOT: usize = 262_144;

pub struct Reply { pub output: Option<Value>, pub code: i32 }
impl Reply {
    pub fn json(value: Value, code: i32) -> Self { Self { output: Some(value), code } }
    fn quiet(code: i32) -> Self { Self { output: None, code } }
}

// Injection is internal to the binary's unit tests; production has no fixture
// environment variables and always uses the fixed OpenWrt UCI/ubus commands.
pub(crate) trait Backend {
    fn interfaces(&self) -> Result<Vec<Ipv4Addr>>;
    fn query(&self, host: &str, name: Option<&str>, lan_only: bool) -> Reply;
    fn probe_lan(&self, host: &str, uuid: &str) -> Value;
    fn discover(&self, publish: &mut dyn FnMut(&Value) -> Result<()>) -> Result<Value>;
    fn self_test(&self) -> Result<Value>;
}

pub struct Runtime;
impl Backend for Runtime {
    fn interfaces(&self) -> Result<Vec<Ipv4Addr>> { Ok(LanInfo::load()?.ipv4.into_iter().take(8).collect()) }

    fn query(&self, host: &str, name: Option<&str>, lan_only: bool) -> Reply {
        let started = Instant::now();
        let targets = if lan_only {
            let trusted = host.parse::<Ipv4Addr>().ok().and_then(|ip| {
                LanInfo::load().ok().filter(|lan| lan.trusted_host(ip)).map(|_| ip)
            });
            match trusted {
                Some(ip) => vec![SocketAddr::new(IpAddr::V4(ip), 8009)],
                None => return Reply::json(json!({"error": OUTSIDE_LAN}), 2),
            }
        } else {
            // Legacy explicit `query` accepts hostnames and manually selected
            // non-LAN receivers. Only automatic/LuCI operations are LAN-bound.
            match resolve_explicit(host) {
                Ok(targets) => targets,
                Err(error) => return Reply::json(json!({"error": format!("connect_failed: {error}")}), 0),
            }
        };
        let deadline = started + Duration::from_secs(22);
        let mut last_error = None;
        for target in targets.iter().copied().cycle().take(2) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() { break; }
            match probe(target, QueryMode::LaunchYouTube, left.min(Duration::from_secs(12)), |addr| addr == target) {
                Ok(result) => {
                    return Reply::json(match result.screen_id {
                        Some(screen_id) => json!({"screen_id": screen_id, "name": name.filter(|s| !s.is_empty()).unwrap_or("Chromecast"), "offset": 0}),
                        None => json!({"error": "no_screen_id"}),
                    }, 0);
                }
                Err(error) => last_error = Some(error.to_string()),
            }
        }
        Reply::json(json!({"error": format!("connect_failed: {}", last_error.unwrap_or_else(|| "timeout".into()))}), 0)
    }

    fn probe_lan(&self, host: &str, uuid: &str) -> Value {
        let Some(ip) = host.parse::<Ipv4Addr>().ok() else { return json!({"error": OUTSIDE_LAN}); };
        let Ok(lan) = LanInfo::load() else { return json!({"error": OUTSIDE_LAN}); };
        if !lan.trusted_host(ip) { return json!({"error": OUTSIDE_LAN}); }
        if scan::normalize_uuid(uuid).is_none() { return json!({"error": "Cast receiver unavailable"}); }
        match probe(SocketAddr::new(IpAddr::V4(ip), 8009), QueryMode::Passive, Duration::from_secs(8), |addr| {
            matches!(addr.ip(), IpAddr::V4(v4) if lan.trusted_host(v4))
        }) {
            Ok(result) => json!({"cast": true, "screen_id": result.screen_id}),
            Err(_) => json!({"error": "Cast receiver unavailable"}),
        }
    }

    fn discover(&self, publish: &mut dyn FnMut(&Value) -> Result<()>) -> Result<Value> {
        let deadline = Instant::now() + Duration::from_secs(23);
        let lan = match LanInfo::load() {
            Ok(lan) => lan,
            Err(error) => return Ok(json!({"error": format!("discovery_failed: {error}")})),
        };
        if lan.ipv4.is_empty() && lan.interface_names().is_empty() {
            return Ok(json!({"error": "no_active_lan_interface"}));
        }
        scan::discover(Arc::new(lan), deadline, publish)
    }

    fn self_test(&self) -> Result<Value> {
        rustwrt_cast_core::self_test()?;
        Ok(json!({"ok": true, "backend": "rust", "version": env!("CARGO_PKG_VERSION"),
            "modules": {"cast": "native Rust", "tls": openssl::version::version(),
                        "protobuf": "prost", "json": "serde_json", "discovery": "mdns-sd"}}))
    }
}

fn resolve_explicit(host: &str) -> Result<Vec<SocketAddr>> {
    if host.is_empty() || host.len() > 253 || host.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid host").into());
    }
    if let Ok(ip) = host.parse::<IpAddr>() { return Ok(vec![SocketAddr::new(ip, 8009)]); }
    let host = host.to_owned();
    let (send, receive) = mpsc::sync_channel(1);
    thread::Builder::new().name("cast-resolve".into()).stack_size(128 * 1024).spawn(move || {
        let result = (host.as_str(), 8009).to_socket_addrs().map(|addresses| {
            let mut addresses: Vec<_> = addresses.take(8).collect();
            addresses.sort_by_key(|addr| !addr.is_ipv4());
            addresses.dedup();
            addresses
        });
        let _ = send.send(result);
    })?;
    let addresses = receive.recv_timeout(Duration::from_secs(3))
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "hostname lookup timed out"))??;
    if addresses.is_empty() { return Err(io::Error::new(io::ErrorKind::NotFound, "host has no addresses").into()); }
    Ok(addresses)
}

/// Publish the same JSON snapshot atomically on the same filesystem. Creation
/// fails if a stale/symlink temporary path exists; it never follows that path.
pub(crate) fn atomic_json(path: &Path, value: &Value) -> Result<()> {
    let payload = serde_json::to_vec(value)?;
    if payload.len() > MAX_SNAPSHOT {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "snapshot too large").into());
    }
    let temp = path.with_extension("tmp");
    if path == temp { return Err(io::Error::new(io::ErrorKind::InvalidInput, "output must not end in .tmp").into()); }
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(&temp)?;
    let result = (|| -> Result<()> {
        file.write_all(&payload)?;
        file.flush()?;
        drop(file);
        fs::rename(&temp, path)?;
        Ok(())
    })();
    if result.is_err() { let _ = fs::remove_file(&temp); }
    result
}

pub(crate) fn execute(args: &[String], backend: &impl Backend) -> Result<Reply> {
    let Some(action) = args.first().map(String::as_str) else { return Ok(Reply::json(json!({"error": "usage"}), 2)); };
    match action {
        "self-test" => Ok(Reply::json(backend.self_test()?, 0)),
        "interfaces" => Ok(Reply::json(json!({"ipv4": backend.interfaces()?.into_iter().take(8).map(|ip| ip.to_string()).collect::<Vec<_>>()}), 0)),
        "discover" => {
            let path = args.get(1).map(Path::new);
            let result = backend.discover(&mut |snapshot| {
                if let Some(path) = path { atomic_json(path, snapshot)?; }
                Ok(())
            })?;
            if let Some(path) = path {
                atomic_json(path, &result)?;
                Ok(Reply::quiet(0))
            } else { Ok(Reply::json(result, 0)) }
        }
        "probe-lan" => {
            if args.len() != 4 { return Ok(Reply::quiet(2)); }
            atomic_json(Path::new(&args[3]), &backend.probe_lan(&args[1], &args[2]))?;
            Ok(Reply::quiet(0))
        }
        "query-lan" => {
            if args.len() != 2 { return Ok(Reply::json(json!({"error": OUTSIDE_LAN}), 2)); }
            Ok(backend.query(&args[1], None, true))
        }
        "query" => {
            if args.len() < 2 { return Ok(Reply::json(json!({"error": "missing host"}), 2)); }
            Ok(backend.query(&args[1], args.get(2).map(String::as_str), false))
        }
        _ => Ok(Reply::json(json!({"error": format!("unknown_action: {action}")}), 2)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, path::PathBuf, time::{SystemTime, UNIX_EPOCH}};

    struct Fake { calls: RefCell<Vec<String>> }
    impl Fake { fn new() -> Self { Self { calls: RefCell::new(Vec::new()) } } }
    impl Backend for Fake {
        fn interfaces(&self) -> Result<Vec<Ipv4Addr>> { Ok((1..=10).map(|v| Ipv4Addr::new(192, 168, v, 1)).collect()) }
        fn query(&self, host: &str, name: Option<&str>, lan_only: bool) -> Reply {
            self.calls.borrow_mut().push(format!("query:{host}:{}:{lan_only}", name.unwrap_or("")));
            Reply::json(json!({"screen_id":"mock_123456", "name":name.unwrap_or("Chromecast"), "offset":0}), 0)
        }
        fn probe_lan(&self, host: &str, uuid: &str) -> Value {
            self.calls.borrow_mut().push(format!("probe:{host}:{uuid}"));
            json!({"cast":true,"screen_id":null})
        }
        fn discover(&self, publish: &mut dyn FnMut(&Value) -> Result<()>) -> Result<Value> {
            publish(&json!({"devices":[],"unpaired":[]}))?;
            let result = json!({"devices":[],"unpaired":[{"name":"TV", "id":"mock"}]});
            publish(&result)?;
            Ok(result)
        }
        fn self_test(&self) -> Result<Value> { Ok(json!({"ok":true, "backend":"rust"})) }
    }
    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let p = std::env::temp_dir().join(format!("cast-bridge-test-{}-{stamp}", std::process::id()));
            fs::create_dir(&p).unwrap(); Self(p)
        }
    }
    impl Drop for Scratch { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
    fn argv(args: &[&str]) -> Vec<String> { args.iter().map(|a| a.to_string()).collect() }

    #[test] fn stdout_interfaces_matches_ucode_schema_and_cap() {
        let reply = execute(&argv(&["interfaces"]), &Fake::new()).unwrap();
        assert_eq!(reply.code, 0);
        let output = reply.output.unwrap();
        assert_eq!(output["ipv4"].as_array().unwrap().len(), 8);
        assert_eq!(output["ipv4"][0], "192.168.1.1");
    }
    #[test] fn query_preserves_explicit_host_and_optional_name() {
        let fake = Fake::new();
        let reply = execute(&argv(&["query", "living-room.local", "Living room"]), &fake).unwrap();
        assert_eq!(reply.output.unwrap()["offset"], 0);
        assert_eq!(*fake.calls.borrow(), vec!["query:living-room.local:Living room:false"]);
    }
    #[test] fn query_lan_uses_lan_policy() {
        let fake = Fake::new();
        execute(&argv(&["query-lan", "192.168.1.20"]), &fake).unwrap();
        assert_eq!(*fake.calls.borrow(), vec!["query:192.168.1.20::true"]);
    }
    #[test] fn bad_query_lan_arity_is_error_two() {
        let reply = execute(&argv(&["query-lan"]), &Fake::new()).unwrap();
        assert_eq!(reply.code, 2); assert_eq!(reply.output.unwrap()["error"], OUTSIDE_LAN);
    }
    #[test] fn probe_lan_writes_json_without_stdout() {
        let dir = Scratch::new(); let path = dir.0.join("probe.json");
        let fake = Fake::new();
        let reply = execute(&argv(&["probe-lan","192.168.1.20","01234567-89ab-cdef-0123-456789abcdef",path.to_str().unwrap()]), &fake).unwrap();
        assert!(reply.output.is_none()); assert_eq!(reply.code,0);
        assert_eq!(serde_json::from_slice::<Value>(&fs::read(path).unwrap()).unwrap(), json!({"cast":true,"screen_id":null}));
        assert!(fake.calls.borrow()[0].starts_with("probe:"));
    }
    #[test] fn discover_progress_is_atomic_and_stdout_is_empty() {
        let dir = Scratch::new(); let path = dir.0.join("cast.json");
        let reply = execute(&argv(&["discover",path.to_str().unwrap()]), &Fake::new()).unwrap();
        assert!(reply.output.is_none()); assert_eq!(reply.code,0);
        assert!(!path.with_extension("tmp").exists());
        let result: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(result["unpaired"][0]["name"], "TV");
    }
    #[test] fn discover_without_path_has_one_json_result() {
        let reply = execute(&argv(&["discover"]), &Fake::new()).unwrap();
        assert_eq!(reply.code,0); assert!(reply.output.unwrap()["devices"].is_array());
    }
    #[test] fn atomic_publish_preserves_old_result_if_temp_exists() {
        let dir=Scratch::new(); let path=dir.0.join("cast.json");
        fs::write(&path,b"old").unwrap(); fs::write(path.with_extension("tmp"),b"existing").unwrap();
        assert!(atomic_json(&path,&json!({"devices":[]})).is_err());
        assert_eq!(fs::read(path).unwrap(),b"old");
    }
    #[cfg(unix)]
    #[test] fn atomic_publish_does_not_follow_temp_symlink() {
        let dir=Scratch::new(); let path=dir.0.join("cast.json"); let victim=dir.0.join("victim");
        fs::write(&victim,b"unchanged").unwrap();
        std::os::unix::fs::symlink(&victim,path.with_extension("tmp")).unwrap();
        assert!(atomic_json(&path,&json!({"devices":[]})).is_err());
        assert_eq!(fs::read(victim).unwrap(),b"unchanged");
    }
    #[test] fn errors_keep_legacy_json_contract() {
        assert_eq!(execute(&[],&Fake::new()).unwrap().code,2);
        assert_eq!(execute(&argv(&["query"]),&Fake::new()).unwrap().output.unwrap()["error"],"missing host");
        assert_eq!(execute(&argv(&["unexpected"]),&Fake::new()).unwrap().output.unwrap()["error"],"unknown_action: unexpected");
        assert!(execute(&argv(&["probe-lan"]),&Fake::new()).unwrap().output.is_none());
    }
    #[test] fn explicit_numeric_resolution_needs_no_dns() {
        assert_eq!(resolve_explicit("192.0.2.5").unwrap(),vec!["192.0.2.5:8009".parse::<SocketAddr>().unwrap()]);
        assert!(resolve_explicit("invalid host").is_err());
    }
}
