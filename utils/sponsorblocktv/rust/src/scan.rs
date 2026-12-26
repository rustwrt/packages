// SPDX-License-Identifier: GPL-3.0-or-later
//! Bounded mDNS discovery with passive Cast probes and progressive snapshots.
use crate::lan::LanInfo;
use mdns_sd::{DaemonStatus, IfKind, IfPredicate, RecvTimeoutError, ResolvedService, ServiceDaemon, ServiceEvent};
use rustwrt_cast_core::{probe, QueryMode, Result};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet}, fs, io,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{mpsc, Arc, Mutex}, thread,
    time::{Duration, Instant},
};

const SERVICE: &str = "_googlecast._tcp.local.";
const MAX_RECEIVERS: usize = 128;
const LISTEN_TIME: Duration = Duration::from_secs(15);
const PROBE_TIME: Duration = Duration::from_secs(6);

pub(crate) fn normalize_uuid(raw: &str) -> Option<String> {
    let compact = raw.replace('-', "").to_ascii_lowercase();
    if compact.len() != 32 || !compact.bytes().all(|b| b.is_ascii_hexdigit()) { return None; }
    Some(format!("{}-{}-{}-{}-{}", &compact[..8], &compact[8..12], &compact[12..16], &compact[16..20], &compact[20..]))
}
fn clean(raw: &str, fallback: &str) -> String {
    let text: String = raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let text: String = text.trim().chars().take(100).collect();
    if text.is_empty() { fallback.to_owned() } else { text }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Candidate { uuid: String, host: Ipv4Addr, name: String, model: String, manufacturer: String }
impl Candidate {
    fn from_service(info: &ResolvedService, lan: &LanInfo) -> Option<Self> {
        if info.get_port() != 8009 { return None; }
        let uuid = normalize_uuid(info.get_property_val_str("id")?)?;
        let host = info.get_addresses_v4().into_iter().filter(|ip| lan.trusted_host(*ip)).min()?;
        Some(Self { uuid, host,
            name: clean(info.get_property_val_str("fn").unwrap_or(""), "Chromecast"),
            model: clean(info.get_property_val_str("md").unwrap_or(""), ""),
            manufacturer: clean(info.get_property_val_str("mf").unwrap_or(""), ""),
        })
    }
    fn json(&self) -> Value {
        json!({"name": self.name, "model": self.model, "manufacturer": self.manufacturer,
            "uuid": self.uuid, "id": self.uuid, "host": self.host.to_string(), "port":8009, "source":"Cast"})
    }
}

struct State {
    candidates: BTreeMap<String, Candidate>,
    paired: HashSet<String>,
    submitted: HashSet<String>,
    devices: BTreeMap<String, Value>,
    dirty: bool,
    incomplete: bool,
}
impl State {
    fn new() -> Self {
        Self { candidates: BTreeMap::new(), paired: HashSet::new(), submitted: HashSet::new(), devices: BTreeMap::new(), dirty:true, incomplete:false }
    }
    fn candidate(&mut self, candidate: Candidate) {
        if self.candidates.len() >= MAX_RECEIVERS && !self.candidates.contains_key(&candidate.uuid) { self.incomplete=true; return; }
        if self.candidates.get(&candidate.uuid) == Some(&candidate) { return; }
        if self.submitted.contains(&candidate.uuid) && self.candidates.get(&candidate.uuid).is_some_and(|old| old.host != candidate.host) {
            self.incomplete = true;
        }
        // At most one probe per UUID per scan, even if mDNS changes its host.
        // A changed endpoint remains visible; a fresh scan can retry it.
        self.candidates.insert(candidate.uuid.clone(), candidate);
        self.dirty = true;
    }
    fn completed(&mut self, candidate: &Candidate, screen_id: Option<String>) {
        if self.candidates.get(&candidate.uuid).is_none_or(|current| current.host != candidate.host) { return; }
        let Some(screen_id) = screen_id else { return; };
        if !(8..=128).contains(&screen_id.len()) || !screen_id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-') { return; }
        self.paired.insert(candidate.uuid.clone());
        self.devices.entry(screen_id.clone()).or_insert_with(|| {
            let mut value = candidate.json();
            value["screen_id"] = json!(screen_id);
            value["offset"] = json!(0);
            value["application"] = json!("YouTube MDX");
            value
        });
        self.dirty = true;
    }
    fn snapshot(&self) -> Value {
        fn key(value: &Value) -> (String,String) {
            (value["name"].as_str().unwrap_or("").to_lowercase(), value["id"].as_str().unwrap_or("").to_owned())
        }
        let mut devices: Vec<_> = self.devices.values().cloned().collect();
        let mut unpaired: Vec<_> = self.candidates.values().filter(|c| !self.paired.contains(&c.uuid)).map(Candidate::json).collect();
        devices.sort_by_key(key); unpaired.sort_by_key(key);
        json!({"devices":devices,"unpaired":unpaired})
    }
    fn publish(&mut self, publish: &mut dyn FnMut(&Value) -> Result<()>) -> Result<()> {
        if self.dirty { publish(&self.snapshot())?; self.dirty = false; }
        Ok(())
    }
}

fn worker_count(memory_kib: u64) -> usize {
    if memory_kib >= 128*1024 { 8 } else if memory_kib >= 64*1024 { 4 }
    else if memory_kib >= 32*1024 { 2 } else { 1 }
}
fn available_memory() -> u64 {
    fs::read_to_string("/proc/meminfo").ok().and_then(|text| {
        text.lines().find_map(|line| line.strip_prefix("MemAvailable:").and_then(|v| v.split_whitespace().next()).and_then(|v| v.parse().ok()))
    }).unwrap_or(0)
}

struct Completed { candidate: Candidate, screen_id: Option<String> }
struct Pool {
    jobs: Option<mpsc::SyncSender<Candidate>>,
    results: mpsc::Receiver<Completed>,
    threads: Vec<thread::JoinHandle<()>>,
    inflight: usize,
}
impl Pool {
    fn new(lan: Arc<LanInfo>, deadline: Instant, workers: usize) -> Result<Self> {
        let (send, receive) = mpsc::sync_channel::<Candidate>(workers * 2);
        let receive = Arc::new(Mutex::new(receive));
        let (finished, results) = mpsc::channel();
        let mut pool = Self { jobs:Some(send), results, threads:Vec::new(), inflight:0 };
        for i in 0..workers {
            let jobs = Arc::clone(&receive); let results = finished.clone(); let lan = Arc::clone(&lan);
            pool.threads.push(thread::Builder::new().name(format!("cast-probe-{i}")).stack_size(512 * 1024).spawn(move || loop {
                if Instant::now() >= deadline { break; }
                let next = match jobs.lock() {
                    Ok(jobs) => jobs.recv_timeout(Duration::from_millis(100)),
                    Err(_) => break,
                };
                let candidate = match next {
                    Ok(candidate) => candidate,
                    Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                };
                let left = deadline.saturating_duration_since(Instant::now());
                let screen_id = if left.is_zero() { None } else {
                    // Automatic discovery never launches or stops an application.
                    probe(SocketAddr::new(IpAddr::V4(candidate.host),8009), QueryMode::Passive, left.min(PROBE_TIME),
                        |addr| matches!(addr.ip(),IpAddr::V4(ip) if lan.trusted_host(ip)))
                        .ok().and_then(|result| result.screen_id)
                };
                if results.send(Completed { candidate, screen_id }).is_err() { break; }
            })?);
        }
        Ok(pool)
    }
    fn submit(&mut self, candidate: Candidate) -> bool {
        let Some(jobs) = &self.jobs else { return false; };
        if jobs.try_send(candidate).is_ok() { self.inflight += 1; true } else { false }
    }
    fn record(&mut self, result: Completed, state: &mut State) {
        self.inflight = self.inflight.saturating_sub(1);
        state.completed(&result.candidate, result.screen_id);
    }
    fn drain(&mut self, state: &mut State) {
        while let Ok(result) = self.results.try_recv() { self.record(result,state); }
    }
}
impl Drop for Pool {
    fn drop(&mut self) {
        self.jobs.take();
        for worker in self.threads.drain(..) { let _ = worker.join(); }
    }
}

fn mdns_address_allowed(address: IpAddr, interface: &str, ipv4: &[Ipv4Addr], names: &[String]) -> bool {
    match address {
        IpAddr::V4(ip) => ipv4.contains(&ip),
        IpAddr::V6(ip) => !ip.is_loopback() && !ip.is_unspecified() && !ip.is_multicast()
            && names.iter().any(|name| name == interface),
    }
}

struct Mdns(ServiceDaemon);
impl Drop for Mdns {
    fn drop(&mut self) {
        let _ = self.0.stop_browse(SERVICE);
        if let Ok(done) = self.0.shutdown() { let _ = done.recv_timeout(Duration::from_secs(1)); }
    }
}

fn scan_complete(in_time: bool, incomplete: bool, submitted: usize, candidates: usize, inflight: usize) -> bool {
    in_time && !incomplete && submitted == candidates && inflight == 0
}

pub(crate) fn discover(lan: Arc<LanInfo>, deadline: Instant, publish: &mut dyn FnMut(&Value) -> Result<()>) -> Result<Value> {
    let mut state = State::new();
    state.publish(publish)?;
    let result = (|| -> Result<bool> {
        let mdns = Mdns(ServiceDaemon::new()?);
        mdns.0.disable_interface(IfKind::All)?;
        // Interface names enable IPv4 and IPv6 mDNS on trusted LAN devices only.
        // Active Cast targets remain trusted IPv4, as required by LuCI Add.
        // IfKind::Addr is promoted to a whole interface index by mdns-sd.
        // Match addresses explicitly so a WAN IPv4 alias on that device does
        // not become an additional query source.
        let names = lan.interface_names();
        let ipv4 = lan.ipv4.clone();
        mdns.0.enable_interface(IfKind::Predicate(IfPredicate::new(move |interface| {
            mdns_address_allowed(interface.ip(), &interface.name, &ipv4, &names)
        })))?;
        let status = mdns.0.status()?.recv_timeout(Duration::from_secs(1))?;
        if !matches!(status,DaemonStatus::Running(ref running) if !running.enabled_intfs().is_empty()) {
            return Err(io::Error::new(io::ErrorKind::AddrNotAvailable,"no_active_lan_interface").into());
        }
        let events = mdns.0.browse(SERVICE)?;
        let listen_until = (Instant::now() + LISTEN_TIME).min(deadline);
        // Allocate workers only once a receiver exists; empty scans do no TLS work.
        let mut pool: Option<Pool> = None;
        while Instant::now() < deadline {
            if let Some(pool) = &mut pool { pool.drain(&mut state); }
            if !state.candidates.is_empty() && pool.is_none() {
                pool = Some(Pool::new(Arc::clone(&lan),deadline,worker_count(available_memory()))?);
            }
            if let Some(pool) = &mut pool {
                for candidate in state.candidates.values() {
                    if state.submitted.contains(&candidate.uuid) { continue; }
                    if !pool.submit(candidate.clone()) { break; }
                    state.submitted.insert(candidate.uuid.clone());
                }
            }
            state.publish(publish)?;
            let now = Instant::now();
            if now >= listen_until {
                let Some(pool) = &mut pool else { break; };
                if pool.inflight == 0 { break; }
                if let Ok(result) = pool.results.recv_timeout(deadline.saturating_duration_since(now).min(Duration::from_millis(100))) {
                    pool.record(result,&mut state);
                }
                continue;
            }
            match events.recv_timeout(listen_until.saturating_duration_since(now).min(Duration::from_millis(100))) {
                Ok(ServiceEvent::ServiceResolved(info)) => {
                    if let Some(candidate) = Candidate::from_service(&info,&lan) { state.candidate(candidate); }
                }
                Ok(_) | Err(RecvTimeoutError::Timeout) => {},
                Err(RecvTimeoutError::Disconnected) => return Err(io::Error::new(io::ErrorKind::BrokenPipe,"mDNS service stopped").into()),
            }
        }
        if let Some(pool) = &mut pool { pool.drain(&mut state); }
        state.publish(publish)?;
        Ok(scan_complete(Instant::now() < deadline, state.incomplete,
            state.submitted.len(), state.candidates.len(), pool.as_ref().map_or(0, |p| p.inflight)))
    })();
    let complete = match result {
        Ok(complete) => complete,
        Err(error) => {
            if state.candidates.is_empty() && state.devices.is_empty() {
                return Ok(json!({"error":format!("discovery_failed: {error}"),"complete":false}));
            }
            false
        }
    };
    let mut final_snapshot=state.snapshot();
    final_snapshot["complete"]=json!(complete);
    Ok(final_snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn candidate(n: usize, name: &str) -> Candidate {
        Candidate { uuid: format!("00000000-0000-0000-0000-{n:012x}"),host:Ipv4Addr::new(192,168,1,(n%250+2) as u8),name:name.into(),model:"Model".into(),manufacturer:String::new() }
    }
    #[test] fn mdns_selector_excludes_other_ipv4_aliases_on_the_same_device() {
        let ipv4 = ["192.168.1.1".parse().unwrap()];
        let names = vec!["br-lan".to_owned()];
        assert!(mdns_address_allowed("192.168.1.1".parse().unwrap(), "br-lan", &ipv4, &names));
        assert!(!mdns_address_allowed("203.0.113.1".parse().unwrap(), "br-lan", &ipv4, &names));
        assert!(mdns_address_allowed("fe80::1".parse().unwrap(), "br-lan", &ipv4, &names));
        assert!(!mdns_address_allowed("fe80::2".parse().unwrap(), "eth-wan", &ipv4, &names));
    }
    #[test] fn worker_budget_matches_available_memory() {
        assert_eq!([0,32767,32768,65535,65536,131071,131072].map(worker_count),[1,1,2,2,4,4,8]);
    }
    #[test] fn candidates_remain_unpaired_when_probe_has_no_screen_id() {
        let mut state=State::new(); let c=candidate(1,"TV"); state.candidate(c.clone()); state.completed(&c,None);
        let value=state.snapshot(); assert_eq!(value["devices"],json!([]));
        assert_eq!(value["unpaired"][0]["id"],c.uuid); assert_eq!(value["unpaired"][0]["source"],"Cast");
        assert_eq!(value["unpaired"][0]["port"],8009);
    }
    #[test] fn pairing_deduplicates_screen_ids_and_removes_both_candidates() {
        let mut state=State::new(); let a=candidate(1,"TV A"); let b=candidate(2,"TV B");
        state.candidate(a.clone()); state.candidate(b.clone());
        state.completed(&a,Some("mock_screen_id".into())); state.completed(&b,Some("mock_screen_id".into()));
        let value=state.snapshot(); assert_eq!(value["devices"].as_array().unwrap().len(),1);
        assert_eq!(value["unpaired"],json!([])); assert_eq!(value["devices"][0]["offset"],0);
        assert_eq!(value["devices"][0]["application"],"YouTube MDX");
    }
    #[test] fn candidate_budget_bounds_a_large_network() {
        let mut state=State::new(); for n in 0..200 { state.candidate(candidate(n,"TV")); }
        assert_eq!(state.candidates.len(),128); assert!(state.incomplete); assert_eq!(state.snapshot()["unpaired"].as_array().unwrap().len(),128);
    }
    #[test] fn unchanged_candidates_do_not_publish_duplicate_progress() {
        let mut state=State::new(); let mut publications=Vec::new();
        let mut publish=|v:&Value| { publications.push(v.clone()); Ok(()) };
        state.publish(&mut publish).unwrap(); let c=candidate(1,"TV");
        state.candidate(c.clone()); state.publish(&mut publish).unwrap();
        state.candidate(c); state.publish(&mut publish).unwrap();
        assert_eq!(publications.len(),2); assert_eq!(publications[0],json!({"devices":[],"unpaired":[]}));
    }
    #[test] fn snapshots_sort_names_and_include_all_metadata() {
        let mut state=State::new(); state.candidate(candidate(1,"zebra")); state.candidate(candidate(2,"Alpha"));
        let value=state.snapshot(); assert_eq!(value["unpaired"][0]["name"],"Alpha");
        for field in ["name","model","manufacturer","uuid","id","host","port","source"] { assert!(value["unpaired"][0].get(field).is_some()); }
    }
    #[test] fn changed_endpoint_discards_old_probe_without_repeated_probes() {
        let mut state=State::new(); let c=candidate(1,"TV"); state.candidate(c.clone()); state.submitted.insert(c.uuid.clone());
        let mut changed=c.clone(); changed.host="192.168.1.99".parse().unwrap(); state.candidate(changed);
        assert!(state.submitted.contains(&c.uuid)); assert!(state.incomplete); state.completed(&c,Some("old_screen_id".into()));
        assert_eq!(state.snapshot()["devices"],json!([]));
    }
    #[test] fn completion_requires_all_work_and_no_known_truncation() {
        assert!(scan_complete(true,false,2,2,0));
        assert!(!scan_complete(false,false,2,2,0));
        assert!(!scan_complete(true,true,2,2,0));
        assert!(!scan_complete(true,false,1,2,0));
        assert!(!scan_complete(true,false,2,2,1));
    }
    #[test] fn uuid_and_text_inputs_are_normalized() {
        assert_eq!(normalize_uuid("0123456789ABCDEF0123456789ABCDEF").unwrap(),"01234567-89ab-cdef-0123-456789abcdef");
        assert!(normalize_uuid("not-a-uuid").is_none()); assert_eq!(clean("\n Living\tRoom\r", "Chromecast"),"Living Room");
    }
}
