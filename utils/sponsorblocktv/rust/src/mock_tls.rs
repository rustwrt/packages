//! Integration-style tests against a real TLS peer on loopback.
//!
//! Include from lib.rs with `#[cfg(test)] mod mock_tls;`. The private
//! `probe_allowed` helper is the body of `probe` after its public LAN/port gate.
//! Only that private helper can use an ephemeral test port.

use super::*;
use openssl::{
    asn1::Asn1Time,
    bn::BigNum,
    hash::MessageDigest,
    pkey::PKey,
    rsa::Rsa,
    ssl::{SslAcceptor, SslVersion},
    x509::{X509NameBuilder, X509},
};
use std::{
    net::TcpListener,
    sync::{Arc, OnceLock},
    thread,
};

const APP: &str = "mock-youtube-transport";
const SCREEN: &str = "mock_screen-12345";

fn acceptor() -> Arc<SslAcceptor> {
    static ACCEPTOR: OnceLock<Arc<SslAcceptor>> = OnceLock::new();
    ACCEPTOR
        .get_or_init(|| {
            let key = PKey::from_rsa(Rsa::generate(2048).unwrap()).unwrap();
            let mut name = X509NameBuilder::new().unwrap();
            name.append_entry_by_text("CN", "localhost").unwrap();
            let name = name.build();
            let mut cert = X509::builder().unwrap();
            cert.set_version(2).unwrap();
            let serial = BigNum::from_u32(1).unwrap().to_asn1_integer().unwrap();
            cert.set_serial_number(&serial).unwrap();
            cert.set_subject_name(&name).unwrap();
            cert.set_issuer_name(&name).unwrap();
            cert.set_pubkey(&key).unwrap();
            cert.set_not_before(&Asn1Time::days_from_now(0).unwrap())
                .unwrap();
            cert.set_not_after(&Asn1Time::days_from_now(1).unwrap())
                .unwrap();
            cert.sign(&key, MessageDigest::sha256()).unwrap();
            let cert = cert.build();
            let mut builder = SslAcceptor::mozilla_intermediate(SslMethod::tls()).unwrap();
            builder.set_private_key(&key).unwrap();
            builder.set_certificate(&cert).unwrap();
            builder.check_private_key().unwrap();
            // TLS 1.2 avoids post-handshake ticket traffic obscuring byte-level
            // fragmentation tests. This certificate stays in test memory only.
            builder
                .set_min_proto_version(Some(SslVersion::TLS1_2))
                .unwrap();
            builder
                .set_max_proto_version(Some(SslVersion::TLS1_2))
                .unwrap();
            Arc::new(builder.build())
        })
        .clone()
}

struct Peer {
    stream: SslStream<TcpStream>,
    sender: String,
    commands: Vec<Value>,
}

impl Peer {
    fn receive(&mut self) -> (Envelope, Value) {
        let mut prefix = [0u8; 4];
        self.stream.read_exact(&mut prefix).unwrap();
        let len = u32::from_be_bytes(prefix) as usize;
        assert!((1..=MAX_FRAME).contains(&len));
        let mut bytes = vec![0; len];
        self.stream.read_exact(&mut bytes).unwrap();
        let msg = Envelope::decode(bytes.as_slice()).unwrap();
        assert_eq!(msg.version, 0);
        assert_eq!(msg.kind, 0);
        if self.sender.is_empty() {
            self.sender = msg.from.clone();
        }
        assert_eq!(msg.from, self.sender);
        let body: Value = serde_json::from_str(msg.text.as_deref().unwrap()).unwrap();
        self.commands.push(body.clone());
        (msg, body)
    }

    fn expect(&mut self, channel: &str, destination: &str, kind: &str) -> Value {
        let (msg, body) = self.receive();
        assert_eq!(msg.channel, channel);
        assert_eq!(msg.to, destination);
        assert_eq!(body.get("type").and_then(Value::as_str), Some(kind));
        body
    }

    fn startup(&mut self) -> u64 {
        self.expect(CONNECTION, PLATFORM, "CONNECT");
        self.expect(HEARTBEAT, PLATFORM, "PING");
        self.expect(RECEIVER, PLATFORM, "GET_STATUS")["requestId"]
            .as_u64()
            .unwrap()
    }

    fn send(&mut self, source: &str, channel: &str, body: Value) {
        let bytes = frame(source, &self.sender, channel, body).unwrap();
        self.stream.write_all(&bytes).unwrap();
    }

    fn status_body(request: u64, active: bool) -> Value {
        let applications = if active {
            json!([{
                "appId": YOUTUBE_APP,
                "transportId": APP,
                "sessionId": "mock-session",
                "namespaces": [{"name": MDX}]
            }])
        } else {
            json!([])
        };
        json!({
            "type": "RECEIVER_STATUS",
            "requestId": request,
            "status": {"applications": applications}
        })
    }

    fn status(&mut self, request: u64, active: bool) {
        self.send(PLATFORM, RECEIVER, Self::status_body(request, active));
    }

    fn mdx_request(&mut self) {
        self.expect(CONNECTION, APP, "CONNECT");
        let body = self.expect(MDX, APP, "getMdxSessionStatus");
        assert_eq!(body, json!({"type": "getMdxSessionStatus"}));
    }

    fn screen(&mut self) {
        self.send(
            APP,
            MDX,
            json!({"type": "mdxSessionStatus", "data": {"screenId": SCREEN}}),
        );
    }

    fn assert_no_stop(&self) {
        assert!(self.commands.iter().all(|body| body["type"] != "STOP"));
    }

    fn assert_no_launch(&self) {
        assert!(self.commands.iter().all(|body| body["type"] != "LAUNCH"));
    }

    fn wait_for_client_close(&mut self) {
        let mut byte = [0u8; 1];
        match self.stream.read(&mut byte) {
            Ok(0) => {}
            // A TCP close without TLS close_notify is reported differently
            // across OpenSSL versions; both mean the client has closed.
            Err(error)
                if !matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ) => {}
            result => panic!("client did not close after its timeout: {result:?}"),
        }
    }
}

fn with_peer<R>(
    server: impl FnOnce(&mut Peer) + Send + 'static,
    client: impl FnOnce(SocketAddr) -> R,
) -> R {
    let acceptor = acceptor();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let handle = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(6);
        let tcp = loop {
            match listener.accept() {
                Ok((tcp, _)) => break tcp,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    assert!(Instant::now() < deadline, "mock accept timed out");
                    thread::sleep(Duration::from_millis(5));
                }
                Err(error) => panic!("mock accept failed: {error}"),
            }
        };
        tcp.set_nonblocking(false).unwrap();
        tcp.set_nodelay(true).unwrap();
        tcp.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
        tcp.set_write_timeout(Some(Duration::from_secs(4))).unwrap();
        let stream = acceptor.accept(tcp).unwrap();
        let mut peer = Peer {
            stream,
            sender: String::new(),
            commands: Vec::new(),
        };
        server(&mut peer);
    });
    // Join even if an assertion in the client fails, so a failed test does not
    // leave a background peer running. Socket deadlines bound server waits.
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| client(addr)));
    let server_result = handle.join();
    if let Err(panic) = result {
        std::panic::resume_unwind(panic);
    }
    server_result.unwrap();
    result.unwrap()
}

#[test]
fn tls_passive_mdx_handles_ping_and_closes_without_stopping() {
    let result = with_peer(
        |peer| {
            let request = peer.startup();
            peer.send(PLATFORM, HEARTBEAT, json!({"type": "PING"}));
            peer.expect(HEARTBEAT, PLATFORM, "PONG");
            peer.status(request, true);
            peer.mdx_request();
            // An MDX payload from a different transport must not supply the ID.
            peer.send(
                "unrelated-transport",
                MDX,
                json!({"type": "mdxSessionStatus", "data": {"screenId": "wrong_screen"}}),
            );
            peer.screen();
            peer.expect(CONNECTION, APP, "CLOSE");
            peer.expect(CONNECTION, PLATFORM, "CLOSE");
            peer.assert_no_launch();
            peer.assert_no_stop();
        },
        |addr| probe_allowed(addr, QueryMode::Passive, Duration::from_secs(4)),
    );
    assert_eq!(result.unwrap().screen_id.as_deref(), Some(SCREEN));
}

#[test]
fn tls_passive_without_youtube_does_not_launch_an_app() {
    let result = with_peer(
        |peer| {
            let request = peer.startup();
            peer.status(request, false);
            peer.expect(CONNECTION, PLATFORM, "CLOSE");
            peer.assert_no_launch();
            peer.assert_no_stop();
        },
        |addr| probe_allowed(addr, QueryMode::Passive, Duration::from_secs(4)),
    );
    assert_eq!(result.unwrap().screen_id, None);
}

#[test]
fn tls_explicit_launch_queries_screen_id_after_launch_status() {
    let result = with_peer(
        |peer| {
            let request = peer.startup();
            peer.status(request, false);
            let launch = peer.expect(RECEIVER, PLATFORM, "LAUNCH");
            assert_eq!(launch["appId"], YOUTUBE_APP);
            let launch_request = launch["requestId"].as_u64().unwrap();
            assert_ne!(launch_request, request);
            peer.status(launch_request, true);
            peer.mdx_request();
            peer.screen();
            peer.expect(CONNECTION, APP, "CLOSE");
            peer.expect(CONNECTION, PLATFORM, "CLOSE");
            assert_eq!(
                peer.commands.iter().filter(|body| body["type"] == "LAUNCH").count(),
                1
            );
            peer.assert_no_stop();
        },
        |addr| probe_allowed(addr, QueryMode::LaunchYouTube, Duration::from_secs(4)),
    );
    assert_eq!(result.unwrap().screen_id.as_deref(), Some(SCREEN));
}

#[test]
fn tls_fragmented_header_survives_a_socket_read_timeout() {
    let result = with_peer(
        |peer| {
            let request = peer.startup();
            let bytes = frame(
                PLATFORM,
                &peer.sender,
                RECEIVER,
                Peer::status_body(request, false),
            )
            .unwrap();
            peer.stream.write_all(&bytes[..2]).unwrap();
            // Session's individual read timeout is at most one second. This
            // pause deliberately crosses that timeout with a partial header.
            thread::sleep(Duration::from_millis(1200));
            peer.stream.write_all(&bytes[2..9]).unwrap();
            thread::sleep(Duration::from_millis(10));
            peer.stream.write_all(&bytes[9..]).unwrap();
            peer.expect(CONNECTION, PLATFORM, "CLOSE");
        },
        |addr| probe_allowed(addr, QueryMode::Passive, Duration::from_secs(4)),
    );
    assert_eq!(result.unwrap().screen_id, None);
}

#[test]
fn tls_due_heartbeat_is_sent_while_a_reply_is_already_readable() {
    let (ready_tx, ready_rx) = std::sync::mpsc::channel();
    let result = with_peer(
        move |peer| {
            let request = peer.startup();
            peer.status(request, false);
            // Tell the client that the complete reply is already in its TCP
            // receive queue. Its next read need not time out to drive PING.
            ready_tx.send(()).unwrap();
            peer.expect(HEARTBEAT, PLATFORM, "PING");
            peer.expect(CONNECTION, PLATFORM, "CLOSE");
        },
        |addr| -> Result<Value> {
            let mut session = Session::connect(addr, Instant::now() + Duration::from_secs(4))?;
            session.send(PLATFORM, RECEIVER, json!({"type": "GET_STATUS", "requestId": 1}))?;
            ready_rx.recv_timeout(Duration::from_secs(4))?;
            session.last_ping = Instant::now() - Duration::from_secs(6);
            let result = session.next_json().map(|(_, body)| body);
            let _ = session.send(PLATFORM, CONNECTION, json!({"type": "CLOSE"}));
            result
        },
    );
    assert_eq!(result.unwrap()["type"], "RECEIVER_STATUS");
}

#[test]
fn tls_oversized_frame_is_rejected_from_the_length_prefix() {
    let result = with_peer(
        |peer| {
            peer.startup();
            peer.stream.write_all(&((MAX_FRAME + 1) as u32).to_be_bytes()).unwrap();
            // No payload is sent. Receiving CLOSE proves rejection did not
            // block waiting for the declared body.
            peer.expect(CONNECTION, PLATFORM, "CLOSE");
        },
        |addr| probe_allowed(addr, QueryMode::Passive, Duration::from_secs(4)),
    );
    let error = result.unwrap_err();
    assert_eq!(error.downcast_ref::<io::Error>().unwrap().kind(), io::ErrorKind::InvalidData);
}

#[test]
fn tls_malformed_protobuf_is_reported() {
    let result = with_peer(
        |peer| {
            peer.startup();
            // Field 1 with the invalid protobuf wire type 7.
            peer.stream.write_all(&[0, 0, 0, 1, 0x0f]).unwrap();
            peer.expect(CONNECTION, PLATFORM, "CLOSE");
        },
        |addr| probe_allowed(addr, QueryMode::Passive, Duration::from_secs(4)),
    );
    assert!(result.unwrap_err().downcast_ref::<prost::DecodeError>().is_some());
}

#[test]
fn tls_eof_is_an_error_instead_of_waiting_for_status() {
    let result = with_peer(
        |peer| {
            peer.startup();
            // The peer drops its TLS/TCP connection without a status response.
        },
        |addr| probe_allowed(addr, QueryMode::Passive, Duration::from_secs(4)),
    );
    let error = result.unwrap_err();
    let io_error = error.downcast_ref::<io::Error>().unwrap();
    assert!(!matches!(io_error.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock));
}

fn mdx_timeout(mode: QueryMode) -> Result<Probe> {
    with_peer(
        |peer| {
            let request = peer.startup();
            peer.status(request, true);
            peer.mdx_request();
            // Keep the connection alive but withhold MDX status. The client
            // must terminate using its own deadline, not an EOF from the peer.
            peer.wait_for_client_close();
            peer.assert_no_stop();
            peer.assert_no_launch();
        },
        |addr| probe_allowed(addr, mode, Duration::from_millis(750)),
    )
}

#[test]
fn tls_passive_mdx_timeout_returns_no_screen_id() {
    assert_eq!(mdx_timeout(QueryMode::Passive).unwrap().screen_id, None);
}

#[test]
fn tls_explicit_mdx_timeout_is_reported() {
    let error = mdx_timeout(QueryMode::LaunchYouTube).unwrap_err();
    assert_eq!(error.downcast_ref::<io::Error>().unwrap().kind(), io::ErrorKind::TimedOut);
}

fn raw_peer<R: Send + 'static>(
    server: impl FnOnce(TcpStream) -> R + Send + 'static,
) -> (SocketAddr, thread::JoinHandle<R>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let handle = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(6);
        let tcp = loop {
            match listener.accept() {
                Ok((tcp, _)) => break tcp,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    assert!(Instant::now() < deadline, "raw mock accept timed out");
                    thread::sleep(Duration::from_millis(5));
                }
                Err(error) => panic!("raw mock accept failed: {error}"),
            }
        };
        tcp.set_nonblocking(false).unwrap();
        tcp.set_nodelay(true).unwrap();
        tcp.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        tcp.set_write_timeout(Some(Duration::from_secs(3))).unwrap();
        server(tcp)
    });
    (addr, handle)
}

#[test]
fn tls_handshake_with_a_silent_peer_times_out() {
    let (addr, server) = raw_peer(|mut tcp| {
        let mut received = 0usize;
        let mut bytes = [0u8; 2048];
        loop {
            match tcp.read(&mut bytes) {
                Ok(0) => break,
                Ok(n) => received += n,
                Err(error) if error.kind() == io::ErrorKind::ConnectionReset => break,
                Err(error) => panic!("silent peer did not observe client close: {error}"),
            }
        }
        received
    });
    let result = Session::connect(addr, Instant::now() + Duration::from_millis(250));
    let failed = result.is_err();
    // A HandshakeError can retain its MidHandshakeSslStream. Drop it before
    // joining the server, so the failed client's socket is actually closed.
    drop(result);
    let received = server.join().unwrap();
    assert!(failed, "a silent peer cannot complete TLS");
    assert!(received > 0, "client must send a ClientHello before waiting");
}

#[test]
fn tls_handshake_deadline_expires_despite_trickled_record_bytes() {
    const CHUNKS: usize = 20;
    let (addr, server) = raw_peer(|mut tcp| {
        // A syntactically valid TLS handshake record header declaring 64 bytes.
        // Leave the body incomplete: the TLS engine must keep reading instead
        // of rejecting a completed, invalid handshake message early.
        tcp.write_all(&[0x16, 0x03, 0x03, 0, 64]).unwrap();
        let mut sent = 0usize;
        for _ in 0..CHUNKS {
            thread::sleep(Duration::from_millis(40));
            match tcp.write_all(&[0]) {
                Ok(()) => sent += 1,
                Err(_) => break,
            }
        }
        sent
    });
    let result = Session::connect(addr, Instant::now() + Duration::from_millis(250));
    let failed = result.is_err();
    drop(result);
    let sent = server.join().unwrap();
    assert!(failed, "an incomplete TLS record cannot complete TLS");
    // This asserts interruption of ongoing progress, not a tight elapsed-time
    // measurement. A per-read-only timeout accepts all 20 chunks; a total
    // handshake deadline closes the connection while bytes are still arriving.
    assert!(sent < CHUNKS, "client accepted every trickled chunk past its deadline");
}

#[test]
fn tls_passive_mdx_close_still_reports_a_valid_cast_receiver() {
    let result = with_peer(
        |peer| {
            let request = peer.startup();
            peer.status(request, true);
            peer.mdx_request();
            peer.send(APP, CONNECTION, json!({"type": "CLOSE"}));
            peer.expect(CONNECTION, PLATFORM, "CLOSE");
            peer.assert_no_launch();
            peer.assert_no_stop();
        },
        |addr| probe_allowed(addr, QueryMode::Passive, Duration::from_secs(4)),
    );
    assert_eq!(result.unwrap().screen_id, None);
}
