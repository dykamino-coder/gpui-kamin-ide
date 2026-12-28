//! `kamin-search [--idle-ms N]`: answers ripgrep command lines with what
//! ripgrep 15.2.0 would print, without starting a process per call.
//!
//! Protocol: one JSON object per line on stdin and stdout.
//! - pass absolute search roots. Relative roots fall back to ripgrep in the caller's cwd.
//! - request `{"id":1,"args":[…],"cwd":"…","timeoutMs":N,"maxBytes":N,"maxRecords":N}`;
//! - opt in with `"progress":true` for occasional `{"id":1,"progress":true,"stdoutLen":0}` frames;
//! - optional `"snippet":[before,after]` for matching lines: a JSON object a line (snippets.rs);
//! - optional `"newest":N` for files-with-matches: when echoed, paths are newest first, NUL-delimited;
//! - cancel `{"id":1,"cancel":true}`;
//! - answer `{"id":1,"code":0,"stdoutLen":N,"stderr":"…","truncated":false,"timedOut":false}`
//!   followed by exactly N bytes of stdout (no encoding: large listings would
//!   cost more to escape and parse than to search),
//!   or `{"id":1,"unsupported":"why"}` when the extension must run ripgrep.
//!
//! The process ends when stdin closes (its parent is gone) or after the idle
//! time without a request. Requests run on their own threads; cancel and the
//! deadline are also checked while reading a file.

mod args;
mod config;
mod newest;
mod output;
mod progress;
mod reader;
mod run;
#[cfg(test)]
mod run_diff_tests;
mod snippets;

use serde::Deserialize;
use std::collections::HashMap;
use std::io::{BufRead as _, Write as _};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const DEFAULT_IDLE_MS: u64 = 10 * 60 * 1000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    id: u64,
    #[serde(default)]
    cancel: bool,
    #[serde(default)]
    progress: bool,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    cwd: String,
    timeout_ms: Option<u64>,
    max_bytes: Option<usize>,
    max_records: Option<usize>,
    newest: Option<usize>,
    snippet: Option<(usize, usize)>,
}

type Running = Arc<Mutex<HashMap<u64, Arc<AtomicBool>>>>;

/// Keep the frame contiguous on stdout without copying its body.
fn write_answer(header: &serde_json::Value, body: &[u8]) -> std::io::Result<()> {
    let mut line = serde_json::to_vec(header)?;
    line.push(b'\n');
    let mut out = std::io::stdout().lock();
    out.write_all(&line)?;
    out.write_all(body)?;
    out.flush()
}

fn answer(req: &Request, cancelled: &AtomicBool) -> (serde_json::Value, Vec<u8>) {
    let unsupported = |why: String| {
        (
            serde_json::json!({ "id": req.id, "unsupported": why, "stdoutLen": 0 }),
            Vec::new(),
        )
    };
    let mut q = match args::parse(&req.args) {
        Ok(q) => q,
        Err(why) => return unsupported(why),
    };
    // WalkBuilder::current_dir scopes ignore rules, not filesystem reads.
    // Each request may come from a different workspace. Let ripgrep run in
    // the requested directory rather than resolving paths in the daemon.
    if q.paths.iter().any(|path| path.is_relative()) {
        return unsupported("relative search path".into());
    }
    if !q.no_config && config_path_set() {
        return unsupported("RIPGREP_CONFIG_PATH is set".into());
    }
    let control = run::Control {
        progress: req.progress.then(|| progress::Progress::new(req.id)),
        cancelled,
        deadline: req
            .timeout_ms
            .map(|ms| Instant::now() + Duration::from_millis(ms)),
        max_bytes: req.max_bytes.unwrap_or(usize::MAX),
        max_records: req.max_records.unwrap_or(0),
    };
    if q.mode == args::Mode::FilesWithMatches && control.max_records == 0 {
        q.newest = req.newest.filter(|n| (1..=4096).contains(n));
    }
    q.snippet = req.snippet.filter(|_| q.mode == args::Mode::Standard);
    match run::run(&q, &PathBuf::from(&req.cwd), &control) {
        Ok(o) => (
            serde_json::json!({
                "id": req.id,
                "code": o.code,
                "newest": q.newest,
                "stdoutLen": o.stdout.len(),
                "stderr": o.stderr,
                "truncated": o.truncated,
                "timedOut": o.timed_out,
                "cancelled": o.cancelled,
            }),
            o.stdout,
        ),
        Err(why) => unsupported(why),
    }
}

#[allow(
    clippy::disallowed_methods,
    reason = "a process entry point reads its environment"
)]
fn config_path_set() -> bool {
    std::env::var_os("RIPGREP_CONFIG_PATH").is_some_and(|v| !v.is_empty())
}

fn idle_ms() -> u64 {
    let mut it = std::env::args().skip(1);
    while let Some(a) = it.next() {
        if a == "--idle-ms" {
            return it
                .next()
                .and_then(|v| v.parse().ok())
                .unwrap_or(DEFAULT_IDLE_MS);
        }
    }
    DEFAULT_IDLE_MS
}

fn now_ms(start: Instant) -> u64 {
    u64::try_from(start.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// Windows throttles a window-less process that runs in the background
/// (EcoQoS): measured, a search in this long-lived process became 2–4 times
/// slower than in a freshly started `rg.exe` within seconds of starting.
/// Searches answer a waiting user, so this process opts out, as a foreground
/// tool would be treated.
#[cfg(windows)]
fn opt_out_of_power_throttling() {
    use windows::Win32::System::Threading::{
        GetCurrentProcess, PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        PROCESS_POWER_THROTTLING_EXECUTION_SPEED, PROCESS_POWER_THROTTLING_STATE,
        ProcessPowerThrottling, SetProcessInformation,
    };
    let state = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        StateMask: 0,
    };
    // SAFETY: the pointer and size describe state, which outlives the call.
    let _ = unsafe {
        SetProcessInformation(
            GetCurrentProcess(),
            ProcessPowerThrottling,
            (&raw const state).cast(),
            u32::try_from(std::mem::size_of_val(&state)).unwrap_or(0),
        )
    };
}

#[cfg(not(windows))]
fn opt_out_of_power_throttling() {}

fn main() {
    opt_out_of_power_throttling();
    let running: Running = Arc::new(Mutex::new(HashMap::new()));
    let start = Instant::now();
    let last = Arc::new(AtomicU64::new(0));
    let idle = idle_ms();
    {
        let (running, last) = (running.clone(), last.clone());
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_millis(idle.clamp(50, 60_000) / 2));
                let busy = running.lock().map(|r| !r.is_empty()).unwrap_or(true);
                if !busy && now_ms(start).saturating_sub(last.load(Ordering::SeqCst)) >= idle {
                    std::process::exit(0);
                }
            }
        });
    }
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        last.store(now_ms(start), Ordering::SeqCst);
        let Ok(req) = serde_json::from_str::<Request>(&line) else {
            continue;
        };
        if req.cancel {
            if let Ok(r) = running.lock()
                && let Some(flag) = r.get(&req.id)
            {
                flag.store(true, Ordering::SeqCst);
            }
            continue;
        }
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut r) = running.lock() {
            r.insert(req.id, flag.clone());
        }
        let (running, last) = (running.clone(), last.clone());
        std::thread::spawn(move || {
            let (header, body) = answer(&req, &flag);
            // A full pipe can keep the reply in flight past the idle timeout.
            let _ = write_answer(&header, &body);
            if let Ok(mut r) = running.lock() {
                last.store(now_ms(start), Ordering::SeqCst);
                r.remove(&req.id);
            }
        });
    }
    // stdin closed: the extension host is gone.
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delegates_relative_roots_without_reading_the_daemons_working_directory() {
        let cwd = std::env::temp_dir();
        for args in [
            serde_json::json!(["--files", "--", "."]),
            serde_json::json!(["-l", "-e", "needle", "--", cwd, "src"]),
        ] {
            let req = serde_json::from_value(serde_json::json!({
                "id": 7, "cwd": cwd, "args": args,
            }))
            .unwrap();
            let (reply, body) = answer(&req, &AtomicBool::new(false));
            assert_eq!(reply["id"], 7);
            assert_eq!(reply["unsupported"], "relative search path");
            assert!(body.is_empty());
        }
    }
}
