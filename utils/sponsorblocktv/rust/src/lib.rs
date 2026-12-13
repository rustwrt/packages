// SPDX-License-Identifier: GPL-3.0-or-later
//! Experimental protocol subset. Only use on a trusted, user-controlled LAN.
//! TLS peer authentication is not implemented; self-signed Cast peers are accepted.
use openssl::ssl::{SslConnector, SslMethod, SslStream, SslVerifyMode};
use prost::Message;
use serde_json::{json, Value};
use std::{error::Error, io::{self, Read, Write}, net::{SocketAddr, TcpStream}, time::{Duration, Instant}};

#[cfg(feature = "discovery")]
pub mod discovery;

pub type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;
const PLATFORM: &str = "receiver-0";
const CONNECTION: &str = "urn:x-cast:com.google.cast.tp.connection";
const HEARTBEAT: &str = "urn:x-cast:com.google.cast.tp.heartbeat";
const RECEIVER: &str = "urn:x-cast:com.google.cast.receiver";
const MDX: &str = "urn:x-cast:com.google.youtube.mdx";
const YOUTUBE_APP: &str = "233637DE";
const MAX_FRAME: usize = 64 * 1024;

// Cast V2 wire field numbers. Only the basic non-chunked protocol is supported.
#[derive(Clone, PartialEq, Message)]
struct Envelope {
    #[prost(int32, required, tag = "1")]
    version: i32,
    #[prost(string, required, tag = "2")]
    from: String,
    #[prost(string, required, tag = "3")]
    to: String,
    #[prost(string, required, tag = "4")]
    channel: String,
    #[prost(int32, required, tag = "5")]
    kind: i32,
    #[prost(string, optional, tag = "6")]
    text: Option<String>,
    #[prost(bytes = "vec", optional, tag = "7")]
    binary: Option<Vec<u8>>,
    #[prost(bool, optional, tag = "8")]
    continued: Option<bool>,
}

fn invalid(msg: &str) -> io::Error { io::Error::new(io::ErrorKind::InvalidData, msg) }
fn expired() -> io::Error { io::Error::new(io::ErrorKind::TimedOut, "Cast deadline reached") }
fn remaining(deadline: Instant) -> io::Result<Duration> {
    let t = deadline.saturating_duration_since(Instant::now());
    if t.is_zero() { Err(expired()) } else { Ok(t) }
}
fn checked_len(n: u32) -> io::Result<usize> {
    if n == 0 || n as usize > MAX_FRAME { Err(invalid("invalid Cast frame length")) } else { Ok(n as usize) }
}
fn frame(from: &str, to: &str, channel: &str, body: Value) -> Result<Vec<u8>> {
    let m = Envelope { version: 0, from: from.into(), to: to.into(), channel: channel.into(), kind: 0,
        text: Some(serde_json::to_string(&body)?), binary: None, continued: None };
    let data = m.encode_to_vec();
    checked_len(u32::try_from(data.len())?)?;
    let mut out = Vec::with_capacity(4 + data.len());
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(&data);
    Ok(out)
}
fn transport_id(status: &Value) -> Option<&str> {
    status.pointer("/status/applications")?.as_array()?.iter().find_map(|a| {
        let supports_mdx = a.get("namespaces")?.as_array()?.iter().any(|n| n.get("name").and_then(Value::as_str) == Some(MDX));
        if !supports_mdx { return None; }
        a.get("transportId")?.as_str().filter(|s| !s.is_empty() && s.len() <= 256)
    })
}
fn screen_id(body: &Value) -> Option<&str> {
    if body.get("type")?.as_str()? != "mdxSessionStatus" { return None; }
    body.pointer("/data/screenId")?.as_str().filter(|s| (8..=128).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'))
}

/// A passive scan never starts or stops an application. Explicit launch may change TV UI.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QueryMode { Passive, LaunchYouTube }
#[derive(Debug, PartialEq, Eq)]
pub struct Probe { pub screen_id: Option<String> }

// OpenSSL can perform multiple socket operations during one handshake or record
// read. Refresh each socket timeout against one deadline, rather than giving
// every partial read a fresh full timeout.
#[derive(Debug)]
struct DeadlineStream {
    tcp: TcpStream,
    deadline: Instant,
    read_slice: Duration,
}
impl Read for DeadlineStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.tcp.set_read_timeout(Some(remaining(self.deadline)?.min(self.read_slice)))?;
        self.tcp.read(buf)
    }
}
impl Write for DeadlineStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.tcp.set_write_timeout(Some(remaining(self.deadline)?))?;
        self.tcp.write(buf)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.tcp.flush()
    }
}

struct Session {
    tls: SslStream<DeadlineStream>,
    sender: String,
    deadline: Instant,
    last_ping: Instant,
}
impl Session {
    fn connect(addr: SocketAddr, deadline: Instant) -> Result<Self> {
        let tcp = TcpStream::connect_timeout(&addr, remaining(deadline)?.min(Duration::from_secs(4)))?;
        let tcp = DeadlineStream {
            tcp,
            deadline: deadline.min(Instant::now() + Duration::from_secs(4)),
            read_slice: Duration::from_secs(4),
        };
        let mut builder = SslConnector::builder(SslMethod::tls_client())?;
        // Cast receivers often present self-signed certificates. This is not authentication.
        builder.set_verify(SslVerifyMode::NONE);
        let mut tls = builder.build().configure()?.verify_hostname(false).connect(&addr.ip().to_string(), tcp)?;
        tls.get_mut().deadline = deadline;
        tls.get_mut().read_slice = Duration::from_secs(1);
        let sender = format!("sender-{}", std::process::id());
        let mut s = Self { tls, sender, deadline, last_ping: Instant::now() };
        s.send(PLATFORM, CONNECTION, json!({"type":"CONNECT"}))?;
        s.send(PLATFORM, HEARTBEAT, json!({"type":"PING"}))?;
        Ok(s)
    }
    fn send(&mut self, to: &str, ns: &str, body: Value) -> Result<()> {
        let bytes = frame(&self.sender, to, ns, body)?;
        let mut pos = 0;
        while pos < bytes.len() {
            remaining(self.deadline)?;
            match self.tls.write(&bytes[pos..]) {
                Ok(0) => return Err(io::Error::new(io::ErrorKind::WriteZero, "Cast send").into()),
                Ok(n) => pos += n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {},
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }
    fn read_exact_until(&mut self, mut dest: &mut [u8]) -> Result<()> {
        while !dest.is_empty() {
            // Preserve partial reads across timeouts and drive the heartbeat in the same thread.
            remaining(self.deadline)?;
            if self.last_ping.elapsed() >= Duration::from_secs(5) {
                self.send(PLATFORM, HEARTBEAT, json!({"type":"PING"}))?;
                self.last_ping = Instant::now();
            }
            match self.tls.read(dest) {
                Ok(0) => return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "Cast receiver closed").into()),
                Ok(n) => { let (_, rest) = dest.split_at_mut(n); dest = rest; }
                Err(e) if matches!(e.kind(), io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {},
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }
    fn next_json(&mut self) -> Result<(Envelope, Value)> {
        loop {
            let mut prefix = [0; 4];
            self.read_exact_until(&mut prefix)?;
            let mut bytes = vec![0; checked_len(u32::from_be_bytes(prefix))?];
            self.read_exact_until(&mut bytes)?;
            let msg = Envelope::decode(bytes.as_slice())?;
            if msg.continued == Some(true) { return Err(invalid("chunked Cast message unsupported").into()); }
            if msg.to != self.sender && msg.to != "*" { continue; }
            if msg.kind != 0 { continue; }
            let Some(body) = msg.text.as_deref().and_then(|s| serde_json::from_str::<Value>(s).ok()) else { continue; };
            if msg.channel == HEARTBEAT {
                if body.get("type").and_then(Value::as_str) == Some("PING") {
                    self.send(&msg.from, HEARTBEAT, json!({"type":"PONG"}))?;
                }
                continue;
            }
            return Ok((msg, body));
        }
    }
    fn status(&mut self, launch: bool, request: u32) -> Result<Value> {
        let body = if launch { json!({"type":"LAUNCH","appId":YOUTUBE_APP,"requestId":request}) }
                   else { json!({"type":"GET_STATUS","requestId":request}) };
        self.send(PLATFORM, RECEIVER, body)?;
        loop {
            let (m, b) = self.next_json()?;
            if m.channel != RECEIVER || m.from != PLATFORM || b.get("requestId").and_then(Value::as_u64) != Some(request as u64) { continue; }
            match b.get("type").and_then(Value::as_str) {
                Some("RECEIVER_STATUS") if b.get("status").is_some() => return Ok(b),
                Some("LAUNCH_ERROR" | "INVALID_REQUEST") => return Err(invalid("receiver rejected request").into()),
                _ => {},
            }
        }
    }
    fn screen(&mut self, app: &str) -> Result<String> {
        self.send(app, CONNECTION, json!({"type":"CONNECT"}))?;
        self.send(app, MDX, json!({"type":"getMdxSessionStatus"}))?;
        loop {
            let (m, b) = self.next_json()?;
            if m.from == app && m.channel == MDX {
                if let Some(id) = screen_id(&b) {
                    let id = id.to_owned();
                    let _ = self.send(app, CONNECTION, json!({"type":"CLOSE"}));
                    return Ok(id);
                }
            }
            if m.channel == CONNECTION && m.from == app && b.get("type").and_then(Value::as_str) == Some("CLOSE") {
                return Err(invalid("YouTube virtual channel closed").into());
            }
        }
    }
}

/// `allowed` implements the caller's endpoint authorization policy. Automatic
/// discovery and LAN operations must check active LAN subnets, not RFC1918 alone.
/// An explicitly selected receiver can use an exact-endpoint predicate instead.
/// A successful passive probe may return no Screen ID when YouTube is not running.
/// Cast device authentication is not implemented; use trusted receivers.
pub fn probe(addr: SocketAddr, mode: QueryMode, timeout: Duration, allowed: impl Fn(SocketAddr) -> bool) -> Result<Probe> {
    if addr.port() != 8009 || !allowed(addr) { return Err(io::Error::new(io::ErrorKind::PermissionDenied, "receiver not on allowed LAN").into()); }
    probe_allowed(addr, mode, timeout)
}

// The public entry point validates the receiver before reaching this function.
// Kept private so local transport tests can use an ephemeral loopback port.
fn probe_allowed(addr: SocketAddr, mode: QueryMode, timeout: Duration) -> Result<Probe> {
    let deadline = Instant::now() + timeout.min(Duration::from_secs(20));
    let mut session = Session::connect(addr, deadline)?;
    let result = (|| -> Result<Probe> {
        let mut status = session.status(false, 1)?;
        if transport_id(&status).is_none() && mode == QueryMode::LaunchYouTube { status = session.status(true, 2)?; }
        let Some(app) = transport_id(&status) else { return Ok(Probe { screen_id: None }); };
        let screen_id = match session.screen(app) {
            Ok(id) => Some(id),
            // A valid receiver status already proves Cast capability. MDX can be
            // unavailable on that receiver without making the passive probe fail.
            Err(_) if mode == QueryMode::Passive => None,
            Err(e) => return Err(e),
        };
        Ok(Probe { screen_id })
    })();
    let _ = session.send(PLATFORM, CONNECTION, json!({"type":"CLOSE"}));
    result
}

/// Verify the local codec and TLS setup without network activity.
pub fn self_test() -> Result<()> {
    let wire = frame("sender-self-test", PLATFORM, HEARTBEAT, json!({"type":"PING"}))?;
    let decoded = Envelope::decode(&wire[4..])?;
    if decoded.channel != HEARTBEAT || decoded.text.as_deref() != Some("{\"type\":\"PING\"}") {
        return Err(invalid("Cast codec self-test failed").into());
    }
    let _ = SslConnector::builder(SslMethod::tls_client())?.build();
    Ok(())
}

#[cfg(test)]
mod mock_tls;

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn frame_roundtrip() {
        let b = frame("sender-test", PLATFORM, HEARTBEAT, json!({"type":"PING"})).unwrap();
        assert_eq!(u32::from_be_bytes(b[..4].try_into().unwrap()) as usize, b.len()-4);
        let m = Envelope::decode(&b[4..]).unwrap();
        assert_eq!(m.channel, HEARTBEAT);
        assert_eq!(serde_json::from_str::<Value>(&m.text.unwrap()).unwrap(), json!({"type":"PING"}));
    }
    #[test] fn limits() { assert!(checked_len(0).is_err()); assert!(checked_len(65537).is_err()); assert!(checked_len(65536).is_ok()); }
    #[test] fn mdx_status() {
        let v = json!({"type":"mdxSessionStatus","data":{"screenId":"abc_1234-xyz"}});
        assert_eq!(screen_id(&v), Some("abc_1234-xyz"));
        assert!(screen_id(&json!({"type":"mdxSessionStatus","data":{"screenId":"../bad"}})).is_none());
    }
    #[test] fn receiver_status() {
        let v = json!({"status":{"applications":[{"transportId":"app-1","namespaces":[{"name":MDX}]}]}});
        assert_eq!(transport_id(&v), Some("app-1"));
        assert!(transport_id(&json!({"status":{}})).is_none());
    }
    #[test] fn rejects_untrusted() {
        let result = probe("192.0.2.1:8009".parse().unwrap(), QueryMode::Passive, Duration::from_secs(1), |_| false);
        assert!(result.is_err());
    }
}
