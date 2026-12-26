use super::*;
use net::{bytes, form, Frames};
use player::Player;
use std::sync::atomic::{AtomicBool, Ordering};
const BASE: &str = "https://www.youtube.com/api/lounge";
const APP: &str = "ytios-phone-20.15.1";
// Never print arbitrary receiver-supplied payloads, tokens or Screen IDs.
fn disconnect_category(reason: Option<&str>) -> &'static str {
    match reason {
        Some("compromisedReceiver") => "offline:compromisedReceiver",
        _ => "offline:screenDisconnected",
    }
}
struct Session {
    sid: String,
    gsession: String,
    aid: i64,
    rid: u64,
    offset: u64,
    token: String,
    name: String,
}
impl Session {
    fn url(&self, rid: &str) -> String {
        let query = form(&[
            ("name", &self.name),
            ("loungeIdToken", &self.token),
            ("SID", &self.sid),
            ("AID", &self.aid.to_string()),
            ("gsessionid", &self.gsession),
            ("device", "REMOTE_CONTROL"),
            ("app", APP),
            ("VER", "8"),
            ("v", "2"),
            ("RID", rid),
        ]);
        format!("{BASE}/bc/bind?{query}")
    }
    fn prepare(&mut self, cmd: &str, args: &Value) -> Result<(String, String)> {
        let verify = cmd == "setVolume" && args["muted"].is_boolean();
        let mut body = form(&[
            ("count", if verify { "2" } else { "1" }),
            ("ofs", &self.offset.to_string()),
            ("req0__sc", cmd),
        ]);
        for (k, v) in args.as_object().ok_or("parameters")? {
            let value = v
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| v.to_string());
            body.push_str(&format!("&req0_{}={}", net::encode(k), net::encode(&value)));
        }
        if verify {
            body.push_str("&req1__sc=getVolume");
        }
        self.offset += if verify { 2 } else { 1 };
        self.rid += 1;
        Ok((self.url(&self.rid.to_string()), body))
    }
    fn apply(&mut self, e: Value, p: &mut Player) -> Result<()> {
        let n = e[0]
            .as_i64()
            .or_else(|| e[0].as_str()?.parse().ok())
            .ok_or("event sequence")?;
        if n <= self.aid {
            return Ok(());
        }
        self.aid = n;
        match e[1][0].as_str().ok_or("event name")? {
            "c" => self.sid = e[1][1].as_str().ok_or("sid")?.into(),
            "S" => self.gsession = e[1][1].as_str().ok_or("session")?.into(),
            "loungeScreenDisconnected" => return Err(disconnect_category(e[1][1]["reason"].as_str()).into()),
            "stop" => return Err("offline:stop".into()),
            name => p.event(name, &e[1][1]),
        }
        Ok(())
    }
}
pub fn auth(screen: &str) -> Result<String> {
    let v = net::json(
        &format!("{BASE}/pairing/get_lounge_token_batch"),
        Some(&form(&[("screen_ids", screen)])),
    )?;
    let token = v["screens"]
        .as_array()
        .and_then(|a| a.iter().find(|s| s["screenId"] == screen))
        .and_then(|s| s["loungeToken"].as_str())
        .filter(|s| !s.is_empty())
        .ok_or("auth")?;
    Ok(token.into())
}
pub fn online(screen: &str, token: &str) -> Result<bool> {
    let v = net::json(
        &format!("{BASE}/pairing/get_screen_availability"),
        Some(&form(&[("lounge_token", token)])),
    )?;
    Ok(v["screens"].as_array().is_some_and(|a| {
        a.iter().any(|s| {
            s["status"] == "online"
                && (s["screenId"].is_null() || s["screenId"] == screen)
                && (s["loungeToken"].is_null() || s["loungeToken"] == token)
        })
    }))
}
fn bind(p: &mut Player, controller: &str, token: &str) -> Result<Session> {
    let name = p.cfg["join_name"]
        .as_str()
        .unwrap_or("SponsorBlockTV")
        .to_owned();
    let params = json!({"setStatesParams":json!({"playbackSpeed":0}).to_string()}).to_string();
    let data = form(&[
        ("id", controller),
        ("mdx-version", "3"),
        ("TYPE", "xmlhttp"),
        ("theme", "cl"),
        ("sessionSource", "MDX_SESSION_SOURCE_UNKNOWN"),
        ("connectParams", &params),
        ("RID", "1"),
        ("CVER", "1"),
        ("capabilities", "que,dsdtr,atp,vsp"),
        ("ui", "false"),
        ("app", APP),
        ("pairing_type", "manual"),
        ("VER", "8"),
        ("loungeIdToken", token),
        ("device", "REMOTE_CONTROL"),
        ("name", &name),
    ]);
    let raw = bytes(
        &format!("{BASE}/bc/bind?RID=1&VER=8&CVER=1&auth_failure_option=send_error"),
        Some(&data),
    )?;
    let mut s = Session {
        sid: String::new(),
        gsession: String::new(),
        aid: -1,
        rid: 1,
        offset: 1,
        token: token.into(),
        name,
    };
    let mut frames = Frames::default();
    frames.feed(&raw, |e| s.apply(e, p))?;
    if !frames.complete() || s.sid.is_empty() || s.gsession.is_empty() {
        return Err("bind".into());
    }
    Ok(s)
}
// No queued control commands. A slow status reply may overlap an urgent
// action only after the entire preceding request has been written.
#[derive(Clone, Copy)]
enum Kind {
    Manual,
    Auto,
    Probe,
}
struct Post {
    url: String,
    body: String,
    kind: Kind,
}
fn writer(events: mpsc::SyncSender<Input>) -> Result<mpsc::SyncSender<Post>> {
    let (send, recv) = mpsc::sync_channel::<Post>(1);
    let warm = net::take_idle();
    thread::Builder::new()
        .name("lounge-post".into())
        .spawn(move || {
            net::accept_idle(warm);
            while let Ok(job) = recv.recv() {
                let result = net::request_observed(
                    &job.url,
                    Some(&job.body),
                    false,
                    |_| Ok(()),
                    || {
                        if matches!(job.kind, Kind::Probe) {
                            let _ = events.send(Input::ProbeWritten(Instant::now()));
                        }
                    },
                )
                .err()
                .map(|e| e.to_string());
                if events.send(Input::Done(job.kind, result)).is_err() {
                    break;
                }
            }
        })?;
    Ok(send)
}
#[derive(Default)]
struct Gate {
    control: bool,
    probe: bool,
    written: Option<Instant>,
}
impl Gate {
    fn ready(&self, urgent: bool) -> bool {
        !self.control
            && (!self.probe
                || (urgent
                    && self
                        .written
                        .is_some_and(|t| t.elapsed() >= Duration::from_millis(120))))
    }
    fn finish(&mut self, kind: Kind) {
        if matches!(kind, Kind::Probe) {
            self.probe = false;
            self.written = None;
        } else {
            self.control = false;
        }
    }
}
enum Input {
    ProbeWritten(Instant),
    Done(Kind, Option<String>),
    Event(u64, Value),
    End(u64, String),
}
#[derive(Default)]
struct ReadControl {
    cancelled: AtomicBool,
    socket: Mutex<Option<std::net::TcpStream>>,
}
impl ReadControl {
    fn attach(&self, sock: &std::net::TcpStream) -> Result<()> {
        let mut guard = self.socket.lock().unwrap();
        if self.cancelled.load(Ordering::Acquire) {
            return Err("cancelled".into());
        }
        *guard = Some(sock.try_clone()?);
        Ok(())
    }
    fn close(&self) {
        self.cancelled.store(true, Ordering::Release);
        if let Some(sock) = self.socket.lock().unwrap().take() {
            let _ = sock.shutdown(std::net::Shutdown::Both);
        }
    }
}
struct Reader(Arc<ReadControl>);
impl Drop for Reader {
    fn drop(&mut self) {
        self.0.close()
    }
}
fn subscribe(epoch: u64, s: &Session, tx: mpsc::SyncSender<Input>) -> Result<Reader> {
    let url = format!("{}&CI=0&TYPE=xmlhttp", s.url("rpc"));
    let stop = Arc::new(ReadControl::default());
    let guard = Reader(stop.clone());
    thread::Builder::new()
        .name("events".into())
        .spawn(move || {
            let mut frames = Frames::default();
            let r = net::request_bound(
                &url,
                None,
                true,
                |part| {
                    if stop.cancelled.load(Ordering::Acquire) {
                        return Err("cancelled".into());
                    }
                    frames.feed(part, |e| {
                        tx.send(Input::Event(epoch, e)).map_err(|_| "closed".into())
                    })
                },
                || {},
                |sock| stop.attach(sock),
            );
            let _ = tx.send(Input::End(
                epoch,
                match r {
                    Err(e) => e.to_string(),
                    Ok(_) if frames.complete() => String::new(),
                    _ => "partial".into(),
                },
            ));
        })?;
    Ok(guard)
}
fn stalled(age: Duration, urgent: bool, playing: bool) -> bool {
    age >= Duration::from_millis(if urgent {
        1900
    } else if playing {
        5000
    } else {
        10500
    })
}
fn fast_auth(error: &str, live: bool, failures: u32) -> bool {
    live && failures == 0 && error == "HTTP 401"
}
fn session(p: &mut Player, commands: &mpsc::Receiver<Value>, mut s: Session) -> Result<()> {
    let (tx, rx) = mpsc::sync_channel(16);
    let mut post = writer(tx.clone())?;
    let mut probe = writer(tx.clone())?;
    let mut gate = Gate::default();
    let mut dispatch = |s: &mut Session, cmd: &str, args: &Value, kind: Kind| -> Result<()> {
        let (url, body) = s.prepare(cmd, args)?;
        let out = if matches!(kind, Kind::Probe) {
            // Only schedule a new probe when both workers are idle. Keep
            // both TLS sessions warm without extra keepalive requests.
            std::mem::swap(&mut post, &mut probe);
            &probe
        } else {
            &post
        };
        out.try_send(Post { url, body, kind })
            .map_err(|_| "writer unavailable".into())
    };
    let mut epoch = 0;
    let mut recovered = None;
    let mut reader = subscribe(epoch, &s, tx.clone())?;
    let mut poll = Instant::now();
    let mut retry = 0;
    let mut opened = Instant::now();
    let mut volume = true;

    let mut volume_retry = Instant::now();
    let mut last_was_volume = false;
    // An idle TV can stay in Lounge without emitting playback updates.
    // Probe an unconfirmed bind promptly instead of waiting for a playback timeout.
    let mut waiting_for_playback = !p.connected();
    loop {
        match rx.recv_timeout(Duration::from_millis(80)) {
            Ok(Input::Event(id, e)) if id == epoch => {
                let was_ad = p.in_ad();
                let screen_was_here = p.screen_here();
                s.apply(e, p)?;
                retry = 0;
                if !screen_was_here && p.screen_here() {
                    p.last = Instant::now();
                    poll = Instant::now();
                    volume = true;
                }
                poll = poll.min(Instant::now() + p.probe_period());
                if was_ad != p.in_ad() {
                    poll = Instant::now() + Duration::from_millis(500)
                }
            }
            Ok(Input::ProbeWritten(t)) => {
                gate.written = Some(t);
            }
            Ok(Input::Done(kind, err)) => {
                gate.finish(kind);
                if matches!(kind, Kind::Manual) {
                    p.delivered(err.is_none());
                }
                if let Some(reason) = err {
                    if reason == "HTTP 401" {
                        eprintln!(
                            "Lounge 401 on {}",
                            if matches!(kind, Kind::Probe) {
                                "probe"
                            } else {
                                "control"
                            }
                        );
                    }
                    if reason.starts_with("HTTP 4") {
                        return Err(reason.into());
                    }
                    poll = Instant::now() + Duration::from_millis(250);
                    if matches!(kind, Kind::Probe) {
                        volume_retry = poll;
                    }
                }
            }
            Ok(Input::End(id, reason)) if id == epoch => {
                if reason == "HTTP 401" {
                    eprintln!("Lounge 401 on event stream");
                }
                if reason.starts_with("HTTP 4") {
                    return Err(reason.into());
                }
                if opened.elapsed().as_secs() < 2 || !reason.is_empty() {
                    retry += 1
                } else {
                    retry = 0
                }
                if retry > 2 {
                    return Err("stream".into());
                }
                if retry > 0 {
                    thread::sleep(Duration::from_millis(200 * retry))
                }
                reader.0.close();
                epoch += 1;
                reader = subscribe(epoch, &s, tx.clone())?;
                opened = Instant::now();
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err("reader".into()),
            _ => {}
        }
        if p.connected() {
            waiting_for_playback = false;
        }
        if p.awaiting_volume() && Instant::now() >= volume_retry {
            volume = true;
        }
        if p.last.elapsed().as_secs() >= p.signal_timeout(waiting_for_playback) {
            return Err("stale".into());
        }
        // Replace only the receive stream; AID deduplicates resumed frames.
        // Ignore late errors and frames from the superseded reader.
        if !waiting_for_playback
            && recovered != Some(p.last)
            && stalled(
                p.last.elapsed(),
                p.audio_waiting() || p.in_ad(),
                p.playing(),
            )
            && opened.elapsed() >= Duration::from_millis(1500)
        {
            recovered = Some(p.last);
            reader.0.close();
            epoch += 1;
            reader = subscribe(epoch, &s, tx.clone())?;
            opened = Instant::now();
            poll = opened;
            volume = true;
            volume_retry = opened;
            eprintln!(
                "Lounge resuming event stream after {} ms",
                p.last.elapsed().as_millis()
            );
        }
        if !gate.ready(p.audio_urgent()) {
            p.refresh_ad();
            continue;
        }
        if let Some((cmd, args)) = p.select_action(gate.probe) {
            dispatch(&mut s, &cmd, &args, Kind::Auto)?;
            gate.control = true;
            if cmd == "setVolume" {
                // Wait briefly for a pushed acknowledgement before querying.
                volume = false;
                volume_retry = Instant::now() + Duration::from_millis(250);
            }
            if cmd == "skipAd" || cmd == "seekTo" {
                poll = Instant::now() + Duration::from_millis(300);
            }
            continue;
        }
        if gate.probe {
            continue;
        }
        if let Ok(req) = commands.try_recv() {
            if let Some((name, args)) = p.manual(req) {
                dispatch(&mut s, &name, &args, Kind::Manual)?;
                gate.control = true;
                if name == "setVolume" {
                    volume = true
                }
                poll = Instant::now();
            }
        } else {
            let audio_check = p.audio_waiting() && Instant::now() >= volume_retry;
            if audio_check || volume || Instant::now() >= poll {
                let ask_volume =
                    (audio_check || volume) && (!last_was_volume || Instant::now() < poll);
                last_was_volume = ask_volume;
                let query = if ask_volume {
                    "getVolume"
                } else {
                    "getNowPlaying"
                };
                dispatch(&mut s, query, &json!({}), Kind::Probe)?;
                gate.probe = true;
                if ask_volume {
                    volume_retry = Instant::now()
                        + Duration::from_millis(if p.in_ad() || audio_check { 550 } else { 1800 });
                    volume = false;
                } else {
                    poll = Instant::now() + p.probe_period();
                }
            }
        }
        std::hint::black_box(&reader);
    }
}
pub fn run(p: &mut Player, commands: mpsc::Receiver<Value>, screen: String, controller: String) {
    let mut renewed = Instant::now();
    let mut token = String::new();
    let mut failures = 0u32;
    let mut offline_count = 0u32;
    let mut direct_bind = false;
    let mut last_error = String::new();
    let mut last_refresh: Option<Instant> = None;
    loop {
        let outcome = (|| -> Result<()> {
            if token.is_empty() || renewed.elapsed().as_secs() > 1800 {
                token = auth(&screen)?;
                renewed = Instant::now();
            }
            // A recent successful bind already proved availability. Retry once
            // with the same token before paying for another availability lookup.
            if !std::mem::take(&mut direct_bind) && !online(&screen, &token)? {
                if renewed.elapsed().as_secs() > 120 {
                    token.clear()
                }
                return Err("offline".into());
            }
            p.reset("checking");
            let s = bind(p, &controller, &token)?;
            p.last = Instant::now();
            session(p, &commands, s)
        })();
        let error = outcome.unwrap_err().to_string();
        let urgent_refresh = fast_auth(&error, p.connected(), failures)
            && last_refresh.is_none_or(|t| t.elapsed().as_secs() >= 30);
        if urgent_refresh {
            last_refresh = Some(Instant::now());
            direct_bind = true;
        }
        if p.connected() {
            failures = 0;
            offline_count = 0;
        }
        let state = match error.as_str() {
            "offline" | "offline:compromisedReceiver" | "offline:screenDisconnected" | "offline:stop" => "offline",
            "auth" | "HTTP 401" | "HTTP 403" => {
                token.clear();
                "auth_error"
            }
            "stale" | "stream" | "HTTP 400" => {
                if failures == 0 {
                    direct_bind = true
                } else if failures == 1 {
                    token.clear();
                }
                "reconnecting"
            }
            _ => "reconnecting",
        };
        p.reset(state);
        while commands.try_recv().is_ok() {}
        let wait = if urgent_refresh {
            0
        } else if state == "offline" {
            failures = 0;
            offline_count = offline_count.saturating_add(1);
            if offline_count <= 30 {
                1000
            } else {
                2000
            }
        } else {
            failures = (failures + 1).min(6);
            (200u64 << (failures - 1)).min(1500)
        };
        let category = match error.as_str() {
            "auth" | "stale" | "stream" | "bind" | "connect" | "TLS handshake" | "offline"
            | "offline:compromisedReceiver" | "offline:screenDisconnected" | "offline:stop" => {
                error.as_str()
            }
            _ if error.starts_with("HTTP ") && error.len() == 8 => error.as_str(),
            _ => "transport",
        };
        if (state != "offline" && (failures <= 3 || last_error != category))
            || (category.starts_with("offline:") && last_error != category) {
            eprintln!("Lounge {state} ({category}), retry in {wait} ms");
        }
        last_error = category.to_owned();
        thread::sleep(Duration::from_millis(wait));
    }
}
#[test]
fn resume_and_disconnect() -> Result<()> {
    let mut p = Player::new(
        Arc::new(Mutex::new(json!({}))),
        PathBuf::from("/nonexistent/test"),
        json!({}),
        0.,
    )?;
    let mut s = Session {
        sid: "a".into(),
        gsession: "b".into(),
        aid: 1,
        rid: 1,
        offset: 1,
        token: "dummy".into(),
        name: "test".into(),
    };
    s.apply(json!([2,["nowPlaying",{"state":1}]]), &mut p)?;
    s.apply(json!([2, ["loungeScreenDisconnected"]]), &mut p)?;
    assert!(s.url("rpc").contains("AID=2&"));
    assert!(p.connected());
    assert_eq!(s.apply(json!([3, ["loungeScreenDisconnected",{"reason":"compromisedReceiver"}]]), &mut p)
        .unwrap_err().to_string(), "offline:compromisedReceiver");
    assert_eq!(s.apply(json!([4, ["loungeScreenDisconnected",{"reason":"untrusted-secret-fixture"}]]), &mut p)
        .unwrap_err().to_string(), "offline:screenDisconnected");
    assert_eq!(s.apply(json!([5, ["stop"]]), &mut p)
        .unwrap_err().to_string(), "offline:stop");
    p.reset("offline");
    assert!(!p.connected());
    Ok(())
}

#[cfg(test)]
pub mod fixture {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    static READS: AtomicUsize = AtomicUsize::new(0);
    static SKIPS: AtomicUsize = AtomicUsize::new(0);
    pub fn reply(
        url: &str,
        post: Option<&str>,
        mut send: impl FnMut(&[u8]) -> Result<()>,
    ) -> Result<()> {
        let events = if url.contains("RID=1&VER=8") {
            json!([[0,["c","session"]],[1,["S","global"]],[2,["nowPlaying",{"state":"1"}]]])
        } else if let Some(body) = post {
            if body.contains("req0__sc=skipAd") {
                SKIPS.fetch_add(1, Ordering::SeqCst);
            }
            return Ok(());
        } else {
            match READS.fetch_add(1, Ordering::SeqCst) {
                0 => {
                    assert!(url.contains("AID=2&"));
                    json!([[3,["adPlaying",{"isSkipEnabled":"false","isSkippable":true}]]])
                }
                1 => {
                    assert!(url.contains("AID=3&"));
                    let unlock=json!([[3,["loungeScreenDisconnected"]],[4,["onAdStateChange",{"isSkipEnabled":"true"}]]]).to_string();
                    send(format!("{}\n{unlock}", unlock.len()).as_bytes())?;
                    // The fixture TV only acknowledges a skip after receiving it.
                    for _ in 0..100 {
                        if SKIPS.load(Ordering::SeqCst) > 0 {
                            break;
                        }
                        thread::sleep(Duration::from_millis(5));
                    }
                    json!([[5,["onAdStateChange",{"adState":"1082"}]],[6,["loungeScreenDisconnected"]]])
                }
                _ => return Err("unexpected subscription".into()),
            }
        };
        let data = events.to_string();
        let wire = format!("{}\n{data}", data.len());
        for part in wire.as_bytes().chunks(7) {
            send(part)?
        }
        Ok(())
    }
    #[test]
    fn reopens_stream_and_skips_once() -> Result<()> {
        let state = Arc::new(Mutex::new(json!({"policy_overrides":{"skip_ads":"1"}})));
        let mut p = Player::new(state, PathBuf::from("/nonexistent/stats"), json!({}), 0.)?;
        let (_tx, rx) = mpsc::sync_channel(1);
        let s = bind(&mut p, "test", "fixture")?;
        assert_eq!(session(&mut p, &rx, s).unwrap_err().to_string(), "offline:screenDisconnected");
        assert_eq!(READS.load(Ordering::SeqCst), 2);
        assert_eq!(SKIPS.load(Ordering::SeqCst), 1);
        assert!(!p.in_ad());
        Ok(())
    }
}

#[test]
fn no_screen_then_join() -> Result<()> {
    let mut p = Player::new(
        Arc::new(Mutex::new(json!({}))),
        PathBuf::from("/nonexistent/test"),
        json!({}),
        0.,
    )?;
    p.reset("checking");
    p.event(
        "loungeStatus",
        &json!({"devices":[{"type":"REMOTE_CONTROL"}]}),
    );
    assert!(p.waiting_for_screen());
    assert_eq!(p.signal_timeout(true), 45);
    assert!(!p.connected());
    p.event(
        "loungeStatus",
        &json!({"devices":[{"type":"LOUNGE_SCREEN"}]}),
    );
    assert!(p.screen_here());
    assert_eq!(p.signal_timeout(true), 7);
    assert_eq!(p.probe_period().as_secs(), 1);
    p.event("nowPlaying", &json!({"state":1,"currentTime":0}));
    assert!(p.connected());
    Ok(())
}

#[test]
fn urgent_control_only_after_probe_written() {
    let mut gate = Gate {
        probe: true,
        ..Gate::default()
    };
    assert!(!gate.ready(true));
    gate.written = Some(Instant::now());
    assert!(!gate.ready(true));
    gate.written = Some(Instant::now() - Duration::from_millis(130));
    assert!(gate.ready(true));
    assert!(!gate.ready(false));
    gate.control = true;
    assert!(!gate.ready(true));
    gate.finish(Kind::Probe);
    assert!(!gate.ready(true));
    assert!(gate.written.is_none());
    gate.finish(Kind::Auto);
    assert!(gate.ready(false));
}
#[test]
fn early_control_completion_cannot_start_second_probe() {
    let mut gate = Gate {
        probe: true,
        control: true,
        written: Some(Instant::now()),
    };
    gate.finish(Kind::Auto);
    assert!(!gate.ready(false));
    gate.finish(Kind::Probe);
    assert!(gate.ready(false));
}

#[test]
fn volume_verification_keeps_request_sequence() -> Result<()> {
    let mut s = Session {
        sid: "a".into(),
        gsession: "b".into(),
        aid: 2,
        rid: 1,
        offset: 1,
        token: "test".into(),
        name: "test".into(),
    };
    for (i, m) in [true, false].iter().enumerate() {
        let (url, b) = s.prepare("setVolume", &json!({"volume":50,"muted":m}))?;
        assert!(url.ends_with(&format!("RID={}", i + 2)));
        assert!(b.starts_with(&format!("count=2&ofs={}&req0__sc=setVolume", 1 + i * 2)));
        assert!(b.ends_with("&req1__sc=getVolume"));
    }
    let (url, b) = s.prepare("next", &json!({}))?;
    assert!(url.ends_with("RID=4"));
    assert_eq!(b, "count=1&ofs=5&req0__sc=next");
    Ok(())
}
#[test]
fn silence_budget() {
    assert!(!stalled(Duration::from_millis(1700), true, false));
    assert!(stalled(Duration::from_secs(2), true, false));
    assert!(!stalled(Duration::from_secs(3), false, true));
    assert!(stalled(Duration::from_secs(5), false, true));
    assert!(!stalled(Duration::from_secs(7), false, false));
}
#[test]
fn refresh_only_live_unauthorized() {
    assert!(fast_auth("HTTP 401", true, 0));
    assert!(!fast_auth("HTTP 401", false, 0));
    assert!(!fast_auth("HTTP 401", true, 1));
    assert!(!fast_auth("HTTP 403", true, 0));
}

#[test]
fn reader_shutdown_interrupts_idle_stream() -> Result<()> {
    use std::net::{TcpListener, TcpStream};
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let sock = TcpStream::connect(listener.local_addr()?)?;
    let (mut peer, _) = listener.accept()?;
    peer.set_read_timeout(Some(Duration::from_secs(1)))?;
    let ctl = Arc::new(ReadControl::default());
    ctl.attach(&sock)?;
    drop(Reader(ctl.clone()));
    assert_eq!(peer.read(&mut [0; 1])?, 0);
    assert!(ctl.attach(&sock).is_err());
    Ok(())
}
