use openssl::ssl::{SslConnector, SslMethod};
use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpStream, ToSocketAddrs},
    sync::OnceLock,
    time::Duration,
};
pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
pub fn encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char)
        } else {
            out.push_str(&format!("%{b:02X}"))
        }
    }
    out
}
pub fn form(fields: &[(&str, &str)]) -> String {
    fields
        .iter()
        .map(|(k, v)| format!("{}={}", encode(k), encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}
fn line(r: &mut impl BufRead) -> Result<String> {
    let mut s = String::new();
    r.take(16384).read_line(&mut s)?;
    if !s.ends_with('\n') {
        return Err("invalid line".into());
    }
    Ok(s.trim().to_string())
}
// Keep a verified connection per TV worker, only for the fixed Lounge origin.
// Streaming responses and metadata never share it.
pub(super) type Transport = openssl::ssl::SslStream<TcpStream>;
thread_local! {
 static IDLE:std::cell::RefCell<Option<(std::time::Instant,Transport)>>=const {std::cell::RefCell::new(None)};
}
pub(super) fn take_idle() -> Option<(std::time::Instant, Transport)> {
    IDLE.with(|c| c.borrow_mut().take())
}
pub(super) fn accept_idle(t: Option<(std::time::Instant, Transport)>) {
    IDLE.with(|c| *c.borrow_mut() = t);
}
fn command_timeout(payload: &str) -> Duration {
    if payload.ends_with("req0__sc=getVolume") || payload.ends_with("req0__sc=getNowPlaying") {
        Duration::from_millis(850)
    } else if payload.contains("req0__sc=setVolume") || payload.ends_with("req0__sc=skipAd") {
        Duration::from_millis(1150)
    } else {
        Duration::from_millis(2800)
    }
}
fn response(
    mut r: impl BufRead,
    stream: bool,
    mut receive: impl FnMut(&[u8]) -> Result<()>,
) -> Result<bool> {
    let status = line(&mut r)?;
    let code = status.split_whitespace().nth(1).ok_or("status")?;
    if code != "200" {
        return Err(format!("HTTP {code}").into());
    }
    let mut reusable = status.starts_with("HTTP/1.1 ");
    let mut chunked = false;
    let mut length = None;
    for i in 0..128 {
        let h = line(&mut r)?.to_ascii_lowercase();
        if h.is_empty() {
            break;
        }
        if i == 127 {
            return Err("headers".into());
        }
        if h.starts_with("connection:") && h.contains("close") {
            reusable = false;
        }
        if let Some(n) = h.strip_prefix("content-length:") {
            length = Some(n.trim().parse::<usize>()?)
        }
        if h.starts_with("transfer-encoding:") && h.contains("chunked") {
            chunked = true
        }
    }
    let mut buf = [0; 8192];
    let mut total = 0;
    loop {
        let mut left = if chunked {
            usize::from_str_radix(line(&mut r)?.split(';').next().unwrap_or(""), 16)?
        } else {
            length.unwrap_or(usize::MAX)
        };
        if left == 0 {
            if chunked {
                for _ in 0..32 {
                    if line(&mut r)?.is_empty() {
                        return Ok(reusable);
                    }
                }
                return Err("trailers".into());
            }
            break;
        }
        while left > 0 {
            let cap = buf.len().min(left);
            let n = r.read(&mut buf[..cap])?;
            if n == 0 {
                if !chunked && length.is_none() {
                    return Ok(false);
                }
                return Err("truncated body".into());
            }
            left -= n;
            total += n;
            if !stream && total > 2097152 {
                return Err("oversized".into());
            }
            receive(&buf[..n])?;
        }
        if !chunked {
            break;
        }
        if !line(&mut r)?.is_empty() {
            return Err("chunk ending".into());
        }
    }
    Ok(reusable && length.is_some())
}
pub fn request(
    url: &str,
    post: Option<&str>,
    stream: bool,
    receive: impl FnMut(&[u8]) -> Result<()>,
) -> Result<()> {
    request_observed(url, post, stream, receive, || {})
}
pub fn request_observed(
    url: &str,
    post: Option<&str>,
    stream: bool,
    receive: impl FnMut(&[u8]) -> Result<()>,
    written: impl FnMut(),
) -> Result<()> {
    request_bound(url, post, stream, receive, written, |_| Ok(()))
}
pub fn request_bound(
    url: &str,
    post: Option<&str>,
    stream: bool,
    receive: impl FnMut(&[u8]) -> Result<()>,
    mut written: impl FnMut(),
    attach: impl FnOnce(&TcpStream) -> Result<()>,
) -> Result<()> {
    #[cfg(test)]
    if url.contains("loungeIdToken=fixture")
        || post.is_some_and(|b| b.contains("loungeIdToken=fixture"))
    {
        written();
        return super::lounge::fixture::reply(url, post, receive);
    }
    let (host, path) = url
        .strip_prefix("https://")
        .and_then(|s| s.split_once('/'))
        .ok_or("HTTPS required")?;
    if url.bytes().any(|c| c <= 32 || c == 127) {
        return Err("invalid URL".into());
    }
    let lounge = host == "www.youtube.com" && path.starts_with("api/lounge/");
    let reuse = lounge && !stream && post.is_some();
    let cached = if reuse {
        IDLE.with(|c| c.borrow_mut().take())
            .filter(|(t, _)| t.elapsed().as_secs() < 20)
    } else {
        None
    };
    let warmed = cached.is_some();
    let mut conn = match cached {
        Some((_, c)) => c,
        None => open_tls(host, lounge)?,
    };
    attach(conn.get_ref())?;
    if stream {
        conn.get_ref()
            .set_read_timeout(Some(Duration::from_secs(16)))?;
    }
    let method = if post.is_some() { "POST" } else { "GET" };
    let payload = post.unwrap_or("");
    if reuse {
        conn.get_ref().set_nodelay(true)?;
        conn.get_ref()
            .set_read_timeout(Some(command_timeout(payload)))?;
    }
    let mode = if reuse { "keep-alive" } else { "close" };
    let req=format!("{method} /{path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: Mozilla/5.0\r\nAccept-Encoding: identity\r\nConnection: {mode}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\n\r\n{payload}",payload.len());
    let mut receive = receive;
    let mut seen = false;
    let mut exchange = |conn: &mut Transport| -> Result<bool> {
        conn.write_all(req.as_bytes())?;
        written();
        let mut r = BufReader::new(conn);
        let ok = response(&mut r, stream, |b| {
            seen = true;
            receive(b)
        })?;
        Ok(ok && r.buffer().is_empty())
    };
    let first = exchange(&mut conn);
    // A failed status probe is rescheduled by Lounge so an urgent command
    // can take its place instead of waiting through a second TLS handshake.
    let is_query = path.starts_with("api/lounge/pairing/");
    // Retry only read-only calls on a closed idle socket, never next/previous.
    let keep = match first {
        Err(e) if warmed && !seen && is_query && !e.to_string().starts_with("HTTP ") => {
            conn = open_tls(host, lounge)?;
            conn.write_all(req.as_bytes())?;
            let mut r = BufReader::new(&mut conn);
            response(&mut r, stream, receive)? && r.buffer().is_empty()
        }
        other => other?,
    };
    if reuse && keep {
        IDLE.with(|c| *c.borrow_mut() = Some((std::time::Instant::now(), conn)));
    }
    Ok(())
}
use std::{
    net::SocketAddr,
    sync::{mpsc, Mutex},
    time::Instant,
};
static RECENT: Mutex<Option<(Instant, SocketAddr)>> = Mutex::new(None);
fn candidates(mut list: Vec<SocketAddr>, recent: Option<SocketAddr>) -> Vec<SocketAddr> {
    list.sort_by_key(|a| a.is_ipv6());
    if let Some(good) = recent {
        list.retain(|a| *a != good);
        list.insert(0, good);
    }
    list.dedup();
    let mut selected: Vec<_> = list.iter().take(3).copied().collect();
    if let Some(v6) = list.iter().find(|a| a.is_ipv6() != list[0].is_ipv6()) {
        if !selected.contains(v6) {
            selected.push(*v6);
        }
    }
    selected
}
fn open_tls(host: &str, lounge: bool) -> Result<Transport> {
    static TLS: OnceLock<SslConnector> = OnceLock::new();
    if TLS.get().is_none() {
        let mut tls = SslConnector::builder(SslMethod::tls())?;
        let ca = "/etc/ssl/certs/ca-certificates.crt";
        if std::path::Path::new(ca).is_file() {
            tls.set_ca_file(ca)?
        }
        let _ = TLS.set(tls.build());
    }
    let tls = TLS.get().ok_or("TLS")?;
    let cached = if lounge {
        (*RECENT.lock().unwrap())
            .filter(|(t, _)| t.elapsed().as_secs() < 90)
            .map(|(_, a)| a)
    } else {
        None
    };
    let list = (host, 443)
        .to_socket_addrs()
        .map(|v| v.collect())
        .unwrap_or_default();
    let addrs = candidates(list, cached);
    if !lounge {
        for addr in addrs {
            if let Ok(sock) = TcpStream::connect_timeout(&addr, Duration::from_secs(2)) {
                sock.set_read_timeout(Some(Duration::from_secs(5)))?;
                sock.set_write_timeout(Some(Duration::from_secs(5)))?;
                return tls.connect(host, sock).map_err(|_| "TLS handshake".into());
            }
        }
        return Err("connect".into());
    }
    // Race at most two handshakes. Only the selected connection can carry
    // credentials, BrowserChannel requests or any other application bytes.
    let (tx, rx) = mpsc::channel();
    let mut remaining = addrs.into_iter();
    let mut active = 0;
    let mut last = "connect";
    loop {
        if active < 2 {
            if let Some(addr) = remaining.next() {
                let tx = tx.clone();
                std::thread::Builder::new()
                    .name("lounge-tls".into())
                    .spawn(move || {
                        let result = (|| {
                            let socket =
                                TcpStream::connect_timeout(&addr, Duration::from_millis(950))
                                    .map_err(|_| "connect")?;
                            socket
                                .set_read_timeout(Some(Duration::from_millis(1900)))
                                .map_err(|_| "timeout")?;
                            socket
                                .set_write_timeout(Some(Duration::from_millis(1900)))
                                .map_err(|_| "timeout")?;
                            tls.connect("www.youtube.com", socket)
                                .map_err(|_| "TLS handshake")
                        })();
                        let _ = tx.send((addr, result));
                    })?;
                active += 1;
            }
        }
        if active == 0 {
            return Err(last.into());
        }
        let result = if active < 2 && remaining.len() > 0 {
            match rx.recv_timeout(Duration::from_millis(220)) {
                Ok(v) => v,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                _ => return Err("dial".into()),
            }
        } else {
            rx.recv_timeout(Duration::from_secs(3))
                .map_err(|_| "dial timeout")?
        };
        active -= 1;
        match result {
            (addr, Ok(conn)) => {
                conn.get_ref()
                    .set_read_timeout(Some(Duration::from_millis(2800)))?;
                conn.get_ref()
                    .set_write_timeout(Some(Duration::from_millis(2800)))?;
                *RECENT.lock().unwrap() = Some((Instant::now(), addr));
                return Ok(conn);
            }
            (addr, Err(reason)) => {
                last = reason;
                let mut cache = RECENT.lock().unwrap();
                if cache.is_some_and(|(_, a)| a == addr) {
                    *cache = None;
                }
            }
        }
    }
}
#[test]
fn reuse_verified_address_and_keep_family_fallback() {
    let old: SocketAddr = "192.0.2.1:443".parse().unwrap();
    let alt: SocketAddr = "[2001:db8::1]:443".parse().unwrap();
    let v = candidates(
        vec![
            alt,
            "192.0.2.2:443".parse().unwrap(),
            old,
            "192.0.2.3:443".parse().unwrap(),
        ],
        Some(old),
    );
    assert_eq!(v[0], old);
    assert_eq!(v.len(), 4);
    assert!(v.contains(&alt));
    assert!(candidates(vec![], None).is_empty());
    assert_eq!(candidates(vec![], Some(old)), vec![old]);
}
pub fn bytes(url: &str, post: Option<&str>) -> Result<Vec<u8>> {
    let mut b = vec![];
    request(url, post, false, |v| {
        b.extend_from_slice(v);
        Ok(())
    })?;
    Ok(b)
}
pub fn json(url: &str, post: Option<&str>) -> Result<Value> {
    Ok(serde_json::from_slice(&bytes(url, post)?)?)
}
#[derive(Default)]
pub struct Frames(Vec<u8>);
impl Frames {
    pub fn feed(&mut self, buf: &[u8], mut event: impl FnMut(Value) -> Result<()>) -> Result<()> {
        self.0.extend_from_slice(buf);
        loop {
            let Some(i) = self.0.iter().position(|b| *b == 10) else {
                if self.0.len() > 8 {
                    return Err("frame prefix".into());
                }
                break;
            };
            let n = std::str::from_utf8(&self.0[..i])?.trim().parse::<usize>()?;
            if n > 1048576 {
                return Err("frame size".into());
            }
            let end = i + 1 + n;
            if self.0.len() < end {
                break;
            }
            if n != 0 {
                for e in serde_json::from_slice::<Vec<Value>>(&self.0[i + 1..end])? {
                    event(e)?;
                }
            }
            self.0.drain(..end);
        }
        Ok(())
    }
    pub fn complete(&self) -> bool {
        self.0.is_empty()
    }
}
#[test]
fn framing() -> Result<()> {
    let mut f = Frames::default();
    let mut events = vec![];
    let raw = "[[2,[\"noop\"]]]\n";
    for b in format!("{}\n{raw}", raw.len()).bytes() {
        f.feed(&[b], |v| {
            events.push(v);
            Ok(())
        })?
    }
    assert_eq!(events[0][0], 2);
    assert!(f.complete());
    assert!(f.feed(b"1048577\n", |_| Ok(())).is_err());
    Ok(())
}
#[test]
fn chunks() -> Result<()> {
    let mut out = vec![];
    response(
        std::io::Cursor::new(
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nok\r\n0\r\n\r\n",
        ),
        false,
        |s| {
            out.extend_from_slice(s);
            Ok(())
        },
    )?;
    assert_eq!(out, b"ok");
    Ok(())
}

#[test]
fn keepalive_consumes_trailers() -> Result<()> {
    let mut c=std::io::Cursor::new(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\nTest: ok\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
    let mut out = vec![];
    assert!(response(&mut c, false, |b| {
        out.extend_from_slice(b);
        Ok(())
    })?);
    assert!(!response(&mut c, false, |b| {
        out.extend_from_slice(b);
        Ok(())
    })?);
    assert_eq!(out, b"abcok");
    Ok(())
}
#[test]
fn no_reuse_of_unframed_or_truncated() -> Result<()> {
    let read = |b: &[u8]| response(std::io::Cursor::new(b), false, |_| Ok(()));
    assert!(!read(b"HTTP/1.1 200 OK\r\n\r\nabc")?);
    assert!(read(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nabc").is_err());
    assert!(read(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n").is_err());
    Ok(())
}

#[test]
fn probe_timeout_is_bounded() {
    assert!(command_timeout("count=1&ofs=3&req0__sc=getVolume") < Duration::from_secs(1));
    assert_eq!(
        command_timeout("req0__sc=next"),
        Duration::from_millis(2800)
    );
    assert_eq!(
        command_timeout("req0__sc=setVolume&req0_muted=true"),
        Duration::from_millis(1150)
    );
}
