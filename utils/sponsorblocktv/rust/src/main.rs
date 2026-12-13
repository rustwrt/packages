// SPDX-License-Identifier: GPL-3.0-or-later
//! SponsorBlockTV's bounded, one-shot Cast bridge. stdout is the JSON protocol.
mod bridge;
mod lan;
mod scan;

use serde_json::json;
use std::{io::{self, Write}, sync::mpsc, thread, time::Duration};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let budget = if args.first().map(String::as_str) == Some("probe-lan") { 15 } else { 30 };
    let (finished, done) = mpsc::channel::<()>();
    // This also bounds libc hostname lookup and cleanup if a platform call stalls.
    // It is one small watchdog per short-lived bridge process, not a daemon.
    let watchdog = thread::Builder::new().name("cast-deadline".into()).stack_size(64 * 1024)
        .spawn(move || {
            if let Err(mpsc::RecvTimeoutError::Timeout) = done.recv_timeout(Duration::from_secs(budget)) {
                let _ = writeln!(io::stdout(), "{{\"error\":\"timeout\"}}");
                let _ = io::stdout().flush();
                std::process::exit(124);
            }
        });
    if let Err(error) = watchdog {
        let _ = writeln!(io::stdout(), "{}", json!({"error": error.to_string()}));
        std::process::exit(1);
    }
    let reply = match bridge::execute(&args, &bridge::Runtime) {
        Ok(reply) => reply,
        Err(error) => bridge::Reply::json(json!({"error": error.to_string()}), 1),
    };
    let mut code = reply.code;
    if let Some(value) = reply.output {
        if writeln!(io::stdout(), "{value}").and_then(|_| io::stdout().flush()).is_err() {
            code = 1;
        }
    }
    let _ = finished.send(());
    // A timed-out resolver must not extend the lifetime of this one-shot CLI.
    std::process::exit(code);
}
