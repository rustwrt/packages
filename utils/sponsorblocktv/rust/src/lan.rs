// SPDX-License-Identifier: GPL-3.0-or-later
//! Active LAN policy from UCI/ubus, independent of Cast and mDNS startup.

use rustwrt_cast_core::Result;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{self, Read},
    net::Ipv4Addr,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const COMMAND_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_COMMAND_OUTPUT: usize = 1024 * 1024;
const MAX_LAN_STATUSES: usize = 8;
const MAX_LAN_ADDRESSES: usize = 128;

#[derive(Clone, Debug)]
struct Subnet {
    local: Ipv4Addr,
    network: u32,
    broadcast: u32,
}

#[derive(Clone, Debug)]
pub struct LanInfo {
    pub ipv4: Vec<Ipv4Addr>,
    subnets: Vec<Subnet>,
    names: Vec<String>,
}

impl LanInfo {
    pub fn load() -> Result<Self> {
        // These absolute paths also work in uloop's minimal environment.
        // Missing UCI preserves the original bridge's fallback to network lan.
        let firewall = run_command(
            "/sbin/uci", &["-q", "show", "firewall"], COMMAND_TIMEOUT,
            MAX_COMMAND_OUTPUT,
        ).ok().and_then(|v| String::from_utf8(v).ok()).unwrap_or_default();
        let dump = run_command(
            "/bin/ubus", &["call", "network.interface", "dump"],
            COMMAND_TIMEOUT, MAX_COMMAND_OUTPUT,
        )?;
        let value: Value = serde_json::from_slice(&dump)?;
        Ok(Self::from_dump(&firewall, &value))
    }

    pub fn trusted_host(&self, host: Ipv4Addr) -> bool {
        if self.ipv4.contains(&host) || host.is_unspecified() || host.is_loopback() || host.is_multicast()
            || host.is_link_local()
        {
            return false;
        }
        let address = u32::from(host);
        self.subnets.iter().any(|s| {
            host != s.local && address > s.network && address < s.broadcast
        })
    }

    pub fn interface_names(&self) -> Vec<String> {
        self.names.clone()
    }

    fn from_dump(firewall: &str, dump: &Value) -> Self {
        let networks = lan_networks(firewall);
        let mut result = Self { ipv4: vec![], subnets: vec![], names: vec![] };
        let Some(statuses) = dump.get("interface").and_then(Value::as_array) else {
            return result;
        };
        let eligible = statuses.iter().filter(|s| {
            let name = s.get("interface").and_then(Value::as_str).unwrap_or("");
            s.get("up").and_then(Value::as_bool) == Some(true)
                && networks.contains(name) && name != "wan" && name != "wan6"
        }).take(MAX_LAN_STATUSES);
        for status in eligible {
            if let Some(name) = status.get("l3_device").and_then(Value::as_str)
                .filter(|n| !n.is_empty())
                .or_else(|| status.get("device").and_then(Value::as_str))
                .filter(|n| !n.is_empty() && n.len() <= 64 && !n.chars().any(char::is_control))
            {
                if !result.names.iter().any(|n| n == name) {
                    result.names.push(name.to_owned());
                }
            }
            let Some(addresses) = status.get("ipv4-address").and_then(Value::as_array) else {
                continue;
            };
            for address in addresses.iter().take(MAX_LAN_ADDRESSES) {
                let Some(local) = address.get("address").and_then(Value::as_str)
                    .and_then(|s| s.parse::<Ipv4Addr>().ok()) else { continue; };
                if result.ipv4.len() < MAX_LAN_ADDRESSES && !result.ipv4.contains(&local) {
                    result.ipv4.push(local);
                }
                let Some(prefix) = address.get("mask").and_then(prefix_length) else { continue; };
                // A default route never authorizes the whole Internet.
                if prefix == 0 || result.subnets.len() >= MAX_LAN_ADDRESSES { continue; }
                let mask = u32::MAX << (32 - prefix);
                let network = u32::from(local) & mask;
                result.subnets.push(Subnet { local, network, broadcast: network | !mask });
            }
        }
        result
    }

    #[cfg(test)]
    pub(crate) fn from_fixture(firewall: &str, dump: &Value) -> Self {
        Self::from_dump(firewall, dump)
    }
}

fn prefix_length(value: &Value) -> Option<u32> {
    let prefix = value.as_u64().or_else(|| value.as_str()?.parse().ok())?;
    (prefix <= 32).then_some(prefix as u32)
}

fn lan_networks(firewall: &str) -> BTreeSet<String> {
    let mut networks = BTreeSet::from(["lan".to_owned()]);
    let mut sections: BTreeMap<&str, BTreeMap<&str, Vec<String>>> = BTreeMap::new();
    for line in firewall.lines() {
        let Some((key, value)) = line.split_once('=') else { continue; };
        let mut parts = key.splitn(3, '.');
        if parts.next() != Some("firewall") { continue; }
        let (Some(section), Some(option)) = (parts.next(), parts.next()) else { continue; };
        let Some(words) = shell_words(value) else { continue; };
        sections.entry(section).or_default().insert(option, words);
    }
    for section in sections.values() {
        if !section.get("name").is_some_and(|n| n.len() == 1 && n[0] == "lan") {
            continue;
        }
        if let Some(items) = section.get("network") {
            for item in items {
                networks.extend(item.split_whitespace().map(str::to_owned));
            }
        }
    }
    networks
}

// Parse the POSIX quoting used by `uci show`; this never executes shell text.
fn shell_words(value: &str) -> Option<Vec<String>> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut quote = None;
    let mut started = false;
    let mut chars = value.chars().peekable();
    while let Some(c) = chars.next() {
        match quote {
            Some('\'') => {
                if c == '\'' { quote = None; } else { word.push(c); }
            }
            Some('"') => {
                if c == '"' { quote = None; }
                else if c == '\\' {
                    let next = chars.next()?;
                    if next != '"' && next != '\\' { word.push('\\'); }
                    word.push(next);
                } else { word.push(c); }
            }
            _ => match c {
                '\'' | '"' => { quote = Some(c); started = true; }
                '\\' => { word.push(chars.next()?); started = true; }
                c if c.is_whitespace() => {
                    if started {
                        words.push(std::mem::take(&mut word));
                        started = false;
                    }
                }
                _ => { word.push(c); started = true; }
            },
        }
    }
    if quote.is_some() { return None; }
    if started { words.push(word); }
    Some(words)
}

fn run_command(program: &str, args: &[&str], timeout: Duration, limit: usize) -> io::Result<Vec<u8>> {
    let mut child = Command::new(program).args(args).stdin(Stdio::null())
        .stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let stdout = child.stdout.take().expect("piped stdout");
    let reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout.take(limit as u64 + 1).read_to_end(&mut bytes)?;
        if bytes.len() > limit {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "LAN command output exceeds limit"));
        }
        Ok(bytes)
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                break Err(io::Error::new(io::ErrorKind::TimedOut, "LAN command timed out"));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                break Err(error);
            }
        }
    };
    let bytes = reader.join().map_err(|_| io::Error::other("LAN output reader failed"))?;
    let status = status?;
    let bytes = bytes?;
    if !status.success() {
        return Err(io::Error::other(format!("{program} exited with {status}")));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn status(name: &str, device: &str, address: &str, mask: u32, up: bool) -> Value {
        json!({"interface":name,"l3_device":device,"up":up,
            "ipv4-address":[{"address":address,"mask":mask}]})
    }

    #[test]
    fn lan_zone_lists_include_guest_but_never_wan_or_down_interfaces() {
        let firewall = "firewall.@zone[0]=zone\nfirewall.@zone[0].name='lan'\nfirewall.@zone[0].network='lan guest' 'iot' 'wan' 'wan6'\nfirewall.@zone[1].name='wan'\nfirewall.@zone[1].network='uplink'\n";
        let dump = json!({"interface":[status("lan","br-lan","192.168.1.1",24,true),
            status("guest","br-guest","192.168.2.1",24,true),
            status("iot","br-iot","192.168.3.1",24,false),
            status("wan","eth1","192.168.4.1",24,true),
            status("wan6","eth2","192.168.5.1",24,true),
            status("uplink","eth3","192.168.6.1",24,true)]});
        let lan = LanInfo::from_fixture(firewall, &dump);
        assert_eq!(lan.ipv4, ["192.168.1.1".parse::<Ipv4Addr>().unwrap(), "192.168.2.1".parse().unwrap()]);
        assert_eq!(lan.interface_names(), ["br-lan", "br-guest"]);
        assert!(lan.trusted_host("192.168.2.50".parse().unwrap()));
        assert!(!lan.trusted_host("192.168.4.50".parse().unwrap()));
    }

    #[test]
    fn fallback_and_subnet_boundaries_are_enforced() {
        let lan = LanInfo::from_fixture("", &json!({"interface":[status("lan","br-lan","192.168.1.1",24,true)]}));
        assert!(lan.trusted_host("192.168.1.2".parse().unwrap()));
        for ip in ["192.168.1.1","192.168.1.0","192.168.1.255","192.168.2.2","127.0.0.1","224.0.0.1","169.254.1.2","0.0.0.0"] {
            assert!(!lan.trusted_host(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn invalid_masks_and_default_routes_do_not_authorize_a_receiver() {
        for mask in [0,32,33] {
            let lan = LanInfo::from_fixture("", &json!({"interface":[status("lan","br-lan","192.168.1.1",mask,true)]}));
            assert!(!lan.trusted_host("192.168.1.2".parse().unwrap()));
        }
    }

    #[test]
    fn ipv6_only_lan_retains_its_interface_name() {
        let lan = LanInfo::from_fixture("", &json!({"interface":[{"interface":"lan","up":true,"l3_device":null,"device":"br-lan","ipv6-address":[{"address":"fd00::1","mask":64}]}]}));
        assert!(lan.ipv4.is_empty());
        assert_eq!(lan.interface_names(), ["br-lan"]);
    }

    #[test]
    fn router_aliases_are_not_receivers_on_overlapping_subnets() {
        let lan = LanInfo::from_fixture("", &json!({"interface":[{
            "interface":"lan","up":true,"device":"br-lan","ipv4-address":[
                {"address":"192.168.1.1","mask":24},
                {"address":"192.168.1.2","mask":24}
            ]}]}));
        assert!(!lan.trusted_host("192.168.1.1".parse().unwrap()));
        assert!(!lan.trusted_host("192.168.1.2".parse().unwrap()));
        assert!(lan.trusted_host("192.168.1.3".parse().unwrap()));
    }

    #[test]
    fn uci_quoting_is_parsed_without_shell_execution() {
        assert_eq!(shell_words("'lan guest' 'iot'"), Some(vec!["lan guest".into(),"iot".into()]));
        assert_eq!(shell_words("'a'\\''b'"), Some(vec!["a'b".into()]));
        assert_eq!(shell_words("\"lan\" guest"), Some(vec!["lan".into(),"guest".into()]));
        assert!(shell_words("'unterminated").is_none());
        assert!(shell_words("lan\\").is_none());
    }

    #[test]
    fn helpers_bound_command_output_and_terminate_slow_children() {
        assert_eq!(run_command("/bin/sh", &["-c","printf hello"], Duration::from_secs(2), 8).unwrap(), b"hello");
        assert_eq!(run_command("/bin/sh", &["-c","printf hello"], Duration::from_secs(2), 4).unwrap_err().kind(), io::ErrorKind::InvalidData);
        assert_eq!(run_command("/bin/sleep", &["2"], Duration::from_millis(20), 8).unwrap_err().kind(), io::ErrorKind::TimedOut);
    }
}
