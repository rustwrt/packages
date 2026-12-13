// SPDX-License-Identifier: GPL-3.0-or-later
//! IPv4 discovery prototype, with an explicit LAN interface allowlist.
use crate::Result;
use mdns_sd::{IfKind, RecvTimeoutError, ServiceDaemon, ServiceEvent};
use std::{collections::HashSet, io, net::{IpAddr, Ipv4Addr, SocketAddr}, time::{Duration, Instant}};
const SERVICE: &str = "_googlecast._tcp.local.";

#[derive(Clone, Debug)]
pub struct Candidate {
    pub host: Ipv4Addr,
    pub port: u16,
    pub uuid: String,
    pub name: String,
    pub model: String,
}
fn normalize_uuid(raw: &str) -> Option<String> {
    let compact = raw.replace('-', "").to_ascii_lowercase();
    if compact.len()!=32 || !compact.bytes().all(|c| c.is_ascii_hexdigit()) { return None; }
    Some(format!("{}-{}-{}-{}-{}", &compact[0..8], &compact[8..12], &compact[12..16], &compact[16..20], &compact[20..32]))
}
fn clean(s: &str) -> String { s.chars().filter(|c| !c.is_control()).take(100).collect() }

/// Pass only addresses from active LAN interfaces. `allowed` checks subnet membership.
/// Does not launch apps, probe WAN, or resolve arbitrary hostnames.
pub fn browse_lan(interfaces: &[Ipv4Addr], duration: Duration, allowed: impl Fn(SocketAddr)->bool, mut found: impl FnMut(Candidate)) -> Result<()> {
    if interfaces.is_empty() { return Err(io::Error::new(io::ErrorKind::InvalidInput,"no LAN interfaces").into()); }
    let daemon = ServiceDaemon::new()?;
    let result = (|| -> Result<()> {
        daemon.disable_interface(IfKind::All)?;
        for ip in interfaces { daemon.enable_interface(IfKind::Addr(IpAddr::V4(*ip)))?; }
        let events = daemon.browse(SERVICE)?;
        let deadline = Instant::now() + duration.min(Duration::from_secs(15));
        let mut seen = HashSet::new();
        while Instant::now() < deadline && seen.len() < 128 {
            let left = deadline.saturating_duration_since(Instant::now());
            let event = match events.recv_timeout(left.min(Duration::from_millis(200))) {
                Ok(event) => event,
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => return Err(io::Error::new(io::ErrorKind::BrokenPipe, "mDNS service stopped").into()),
            };
            if let ServiceEvent::ServiceResolved(info) = event {
                if info.get_port() != 8009 { continue; }
                let Some(uuid) = info.get_property_val_str("id").and_then(normalize_uuid) else { continue; };
                let Some(host) = info.get_addresses_v4().into_iter().find(|ip| allowed(SocketAddr::new(IpAddr::V4(*ip),8009))) else { continue; };
                if !seen.insert(uuid.clone()) { continue; }
                found(Candidate { host, port: 8009, uuid,
                    name: clean(info.get_property_val_str("fn").unwrap_or("Chromecast")),
                    model: clean(info.get_property_val_str("md").unwrap_or("")) });
            }
        }
        let _ = daemon.stop_browse(SERVICE);
        Ok(())
    })();
    let _ = daemon.shutdown();
    result
}
