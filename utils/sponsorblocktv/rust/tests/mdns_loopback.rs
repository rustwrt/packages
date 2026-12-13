// SPDX-License-Identifier: GPL-3.0-or-later
//! Real multicast integration test, restricted to IPv4 loopback.
//!
//! Run explicitly on a host that supports mDNS multicast on loopback:
//! cargo test --locked --offline --features discovery --test mdns_loopback -- --ignored

#![cfg(feature = "discovery")]

use mdns_sd::{DaemonStatus, IfKind, ServiceDaemon, ServiceInfo};
use rustwrt_cast_core::discovery::browse_lan;
use std::{
    net::{IpAddr, Ipv4Addr},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

struct Responder(ServiceDaemon);

impl Drop for Responder {
    fn drop(&mut self) {
        if let Ok(done) = self.0.shutdown() {
            let _ = done.recv_timeout(Duration::from_secs(2));
        }
    }
}

#[test]
#[ignore = "requires local mDNS multicast; explicitly run with --ignored"]
fn discovers_googlecast_service_on_loopback_only() {
    let loopback = Ipv4Addr::LOCALHOST;
    let responder = Responder(ServiceDaemon::new().expect("create local responder"));
    // Commands are queued before registration, so no service announcement is
    // sent on a real LAN interface. The production browser gets the same IP.
    responder.0.disable_interface(IfKind::All).unwrap();
    responder
        .0
        .enable_interface(IfKind::Addr(IpAddr::V4(loopback)))
        .unwrap();
    let status = responder
        .0
        .status()
        .expect("request mDNS setup status")
        .recv_timeout(Duration::from_secs(2))
        .expect("receive mDNS setup status");
    let DaemonStatus::Running(state) = status else {
        panic!("mDNS responder is not running: {status:?}");
    };
    assert!(
        !state.enabled_intfs().is_empty(),
        "mDNS cannot enumerate/enable the loopback interface; this host may restrict getifaddrs/netlink: {state:?}"
    );

    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let instance = format!("rustwrt-mock-{}-{}", std::process::id(), stamp.as_nanos());
    let host = format!("{instance}.local.");
    let properties = [
        ("id", "0123456789ABCDEF0123456789ABCDEF"),
        ("fn", "Sandbox Cast Mock"),
        ("md", "Loopback Receiver"),
    ];
    let service = ServiceInfo::new(
        "_googlecast._tcp.local.",
        &instance,
        &host,
        IpAddr::V4(loopback),
        8009,
        &properties[..],
    )
    .expect("valid synthetic Cast service");
    responder.0.register(service).expect("register local service");

    let mut candidates = Vec::new();
    browse_lan(
        &[loopback],
        Duration::from_secs(4),
        |addr| addr.ip() == IpAddr::V4(loopback) && addr.port() == 8009,
        |candidate| candidates.push(candidate),
    )
    .expect("production browser completed");

    let matching: Vec<_> = candidates
        .iter()
        .filter(|candidate| candidate.uuid == "01234567-89ab-cdef-0123-456789abcdef")
        .collect();
    assert_eq!(matching.len(), 1, "synthetic service resolved once: {candidates:?}");
    let candidate = matching[0];
    assert_eq!(candidate.host, loopback);
    assert_eq!(candidate.port, 8009);
    assert_eq!(candidate.name, "Sandbox Cast Mock");
    assert_eq!(candidate.model, "Loopback Receiver");
    println!("Real loopback mDNS resolved: {candidate:?}");
}
