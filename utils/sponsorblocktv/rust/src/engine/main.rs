mod lounge;
mod net;
mod player;
use net::Result;
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{Read, Write},
    os::unix::{
        fs::{OpenOptionsExt, PermissionsExt},
        net::{UnixListener, UnixStream},
    },
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
fn socket_path() -> PathBuf {
    env::var_os("SBTV_SOCKET")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/var/run/sponsorblocktv-rust/engine.sock"))
}
fn md5(s: &str) -> String {
    openssl::hash::hash(openssl::hash::MessageDigest::md5(), s.as_bytes())
        .unwrap()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn save(path: &Path, v: &Value) -> Result<()> {
    let tmp = path.with_extension(format!("{}.new", std::process::id()));
    let mut f = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&tmp)?;
    let result = (|| {
        serde_json::to_writer(&mut f, v)?;
        f.sync_all()?;
        fs::rename(&tmp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
fn read(path: &Path) -> Result<Value> {
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}
fn valid(k: &str, v: &str) -> bool {
    match k {
        "controller_mode" => matches!(v, "standard" | "passive" | "cooperative"),
        "minimum_skip_length" => v.parse::<u32>().is_ok_and(|n| n <= 604800),
        "skip_categories" => {
            v == "none"
                || (v.len() < 200
                    && v.split(',').all(|c| {
                        matches!(
                            c,
                            "sponsor"
                                | "selfpromo"
                                | "intro"
                                | "outro"
                                | "music_offtopic"
                                | "interaction"
                                | "exclusive_access"
                                | "preview"
                                | "filler"
                                | "hook"
                        )
                    }))
        }
        "statistics" | "auto_play" | "mute_ads" | "skip_ads" | "skip_sponsorblock" => {
            matches!(v, "0" | "1")
        }
        _ => false,
    }
}
fn policy(cfg: &Value, d: &Value, path: &Path) -> Result<Value> {
    let mut policy = json!({"controller_mode":"cooperative","minimum_skip_length":"1","skip_categories":"sponsor","statistics":"0","skip_ads":"1","mute_ads":"1","auto_play":"1","skip_sponsorblock":"1"});
    let saved = if path.exists() {
        read(path)?
    } else {
        json!({})
    };
    for (k, v) in policy.as_object_mut().unwrap() {
        for src in [cfg, d, &saved] {
            let value = match &src[k] {
                Value::Bool(b) => u8::from(*b).to_string(),
                Value::Array(a) if a.is_empty() => "none".into(),
                Value::Array(a) => a
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(","),
                Value::String(s) => s.clone(),
                n => n.to_string(),
            };
            if valid(k, &value) {
                *v = json!(value);
            }
        }
    }
    Ok(policy)
}
type State = Arc<Mutex<Value>>;
struct Device {
    state: State,
    tx: mpsc::SyncSender<Value>,
    policy: PathBuf,
}
fn rpc(devices: &[Device], req: Value) -> Result<Value> {
    if req["method"] == "status" {
        return Ok(
            json!({"devices":devices.iter().map(|d|d.state.lock().unwrap().clone()).collect::<Vec<_>>() }),
        );
    }
    for d in devices {
        let mut s = d.state.lock().unwrap();
        if s["id"] != req["id"] {
            continue;
        }
        if req["method"] == "policy" {
            let key = req["key"].as_str().ok_or("key")?;
            let val = req["value"].as_str().ok_or("value")?;
            if !valid(key, val) {
                return Err("invalid policy".into());
            }
            let mut p = s["policy_overrides"].clone();
            p[key] = json!(val);
            save(&d.policy, &p)?;
            s["policy_overrides"] = p.clone();
            return Ok(json!({"ok":true,"saved":true,"policies":p}));
        }
        if req["method"] != "control"
            || s["connection"] != "connected"
            || s["policy_overrides"]["controller_mode"] == "passive"
            || s["command_pending"] == true
        {
            return Err("TV unavailable or busy".into());
        }
        player::command(&s, &req)?;
        s["command_action"] = req["action"].clone();
        d.tx.try_send(req).map_err(|_| "busy")?;
        s["command_status"] = json!("pending");
        s["command_pending"] = json!(true);
        return Ok(json!({"accepted":true}));
    }
    Err("Unknown device".into())
}
fn serve(mut socket: UnixStream, devices: &[Device]) -> Result<()> {
    socket.set_read_timeout(Some(Duration::from_secs(1)))?;
    socket.set_write_timeout(Some(Duration::from_secs(1)))?;
    let req = serde_json::from_reader(Read::by_ref(&mut socket).take(8192))?;
    let reply = rpc(devices, req).unwrap_or_else(|e| json!({"error":e.to_string()}));
    serde_json::to_writer(socket, &reply)?;
    Ok(())
}
fn run() -> Result<()> {
    let args: Vec<_> = env::args().collect();
    let socket = socket_path();
    if args.get(1).is_some_and(|a| a == "verify") {
        let screen = args.get(2).ok_or("screen")?;
        let token = lounge::auth(screen)?;
        for i in 0..2 {
            if i == 1 {
                thread::sleep(Duration::from_millis(800))
            }
            if lounge::online(screen, &token)? {
                println!("online");
                return Ok(());
            }
        }
        return Err("TV offline".into());
    }
    if args.get(1).is_some_and(|a| a == "rpcd") {
        match args.get(2).map(String::as_str) {
            Some("list") => {
                println!(
                    "{}",
                    json!({"status":{},"control":{"id":"","action":"","text":"","value":0},"policy":{"id":"","key":"","value":""}})
                );
                return Ok(());
            }
            Some("call") => {
                let method = args.get(3).ok_or("method")?;
                if !matches!(method.as_str(), "status" | "control" | "policy") {
                    return Err("method".into());
                }
                let mut req = if method == "status" {
                    json!({})
                } else {
                    serde_json::Deserializer::from_reader(std::io::stdin().lock().take(8192))
                        .into_iter::<Value>()
                        .next()
                        .ok_or("argument")??
                };
                let obj = req.as_object_mut().ok_or("object")?;
                obj.retain(|k, _| matches!(k.as_str(), "id" | "action" | "text" | "key" | "value"));
                obj.insert("method".to_string(), json!(method));
                let Ok(mut s) = UnixStream::connect(&socket) else {
                    println!(
                        "{}",
                        if method == "status" {
                            json!({"devices":[]})
                        } else {
                            json!({"error":"Service offline"})
                        }
                    );
                    return Ok(());
                };
                s.set_read_timeout(Some(Duration::from_secs(3)))?;
                serde_json::to_writer(&mut s, &req)?;
                s.shutdown(std::net::Shutdown::Write)?;
                std::io::copy(&mut s, &mut std::io::stdout())?;
                return Ok(());
            }
            _ => return Err("rpcd".into()),
        }
    }
    if args.get(1).is_some_and(|a| a == "rpc") {
        let mut s = UnixStream::connect(&socket)?;
        s.set_read_timeout(Some(Duration::from_secs(3)))?;
        s.write_all(args.get(2).ok_or("request")?.as_bytes())?;
        s.shutdown(std::net::Shutdown::Write)?;
        std::io::copy(&mut s, &mut std::io::stdout())?;
        return Ok(());
    }
    if args.get(1).is_some_and(|a| a == "self-test") {
        println!("{{\"ok\":true,\"version\":\"0.2.0-r3\"}}");
        return Ok(());
    }
    let dir = PathBuf::from(args.get(1).ok_or("data directory")?);
    let cfg = read(&dir.join("config.json"))?;
    let seedpath = dir.join("controller-id");
    if !seedpath.exists() {
        let mut random = [0; 16];
        openssl::rand::rand_bytes(&mut random)?;
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&seedpath)?;
        for b in random {
            write!(f, "{b:02x}")?;
        }
    }
    let seed = fs::read_to_string(seedpath)?;
    if seed.len() != 32 || !seed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("controller seed".into());
    }
    let folder = socket.parent().unwrap();
    fs::create_dir_all(folder)?;
    fs::set_permissions(folder, fs::Permissions::from_mode(0o700))?;
    if UnixStream::connect(&socket).is_ok() {
        return Err("already running".into());
    }
    let _ = fs::remove_file(&socket);
    let listener = UnixListener::bind(&socket)?;
    let mut devices = vec![];
    for d in cfg["devices"].as_array().ok_or("devices")? {
        let screen = d["screen_id"].as_str().ok_or("screen")?.to_owned();
        let id = md5(&screen);
        let controller = md5(&format!("rustwrt-sponsorblocktv:{seed}:{screen}"));
        let path = dir.join(format!("tv-policy-{id}.json"));
        let p = policy(&cfg, d, &path)?;
        let stats = dir.join(format!("tv-stats-{id}.json"));
        let state = Arc::new(Mutex::new(
            json!({"id":id,"name":d["name"],"config_section":d["config_section"],"connection":"connecting","policy_overrides":p,"policy_ready":true,"command_pending":false,"segments":[],"queue_requests":[],"controllers":[],"controller_changes":[],"volume":-1,"playback":-2}),
        ));
        let (tx, rx) = mpsc::sync_channel(1);
        devices.push(Device {
            state: state.clone(),
            tx,
            policy: path,
        });
        let mut player = player::Player::new(
            state,
            stats,
            cfg.clone(),
            d["offset"].as_f64().unwrap_or(0.0) / 1000.0,
        )?;
        thread::Builder::new()
            .name("lounge".into())
            .spawn(move || lounge::run(&mut player, rx, screen, controller))?;
    }
    for stream in listener.incoming().flatten() {
        let _ = serve(stream, &devices);
    }
    Ok(())
}
fn main() {
    if let Err(e) = run() {
        eprintln!("SponsorBlockTV: {e}");
        std::process::exit(1)
    }
}

#[cfg(test)]
mod api_tests {
    use super::*;
    fn request(devices: &[Device], req: Value) -> Result<Value> {
        let (mut client, server) = UnixStream::pair()?;
        serde_json::to_writer(&mut client, &req)?;
        client.shutdown(std::net::Shutdown::Write)?;
        serve(server, devices)?;
        Ok(serde_json::from_reader(client)?)
    }
    #[test]
    fn rpc_status_control_and_busy() -> Result<()> {
        let (tx, rx) = mpsc::sync_channel(1);
        let state = Arc::new(Mutex::new(
            json!({"id":"test","connection":"connected","has_next":true,"policy_overrides":{}}),
        ));
        let devices = [Device {
            state,
            tx,
            policy: PathBuf::new(),
        }];
        assert_eq!(
            request(&devices, json!({"method":"status"}))?["devices"][0]["id"],
            "test"
        );
        let req = json!({"method":"control","action":"next","id":"test"});
        assert_eq!(request(&devices, req.clone())?["accepted"], true);
        assert!(request(&devices, req)?["error"].is_string());
        assert_eq!(rx.try_recv()?["action"], "next");
        Ok(())
    }
    #[test]
    fn rpc_policy_storage() -> Result<()> {
        let (tx, _) = mpsc::sync_channel(1);
        let path = env::temp_dir().join(format!(
            "sbtv-{}-{}.json",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        ));
        let state = Arc::new(Mutex::new(
            json!({"id":"test","policy_overrides":{"skip_ads":"0"}}),
        ));
        let devices = [Device {
            state,
            tx,
            policy: path.clone(),
        }];
        let mut r = json!({"method":"policy","key":"skip_ads","id":"test","value":"invalid"});
        assert!(request(&devices, r.clone())?["error"].is_string());
        assert!(!path.exists());
        r["value"] = json!("1");
        assert_eq!(request(&devices, r)?["saved"], true);
        assert_eq!(read(&path)?["skip_ads"], "1");
        assert_eq!(fs::metadata(&path)?.permissions().mode() & 0o777, 0o600);
        fs::remove_file(path)?;
        Ok(())
    }
}
