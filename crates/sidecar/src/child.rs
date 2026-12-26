//! One host process from start to end: started inside the job before it runs
//! any code, given a deadline for READY, and waited for without depending on
//! its stdout pipe (a descendant can hold that open after the host is gone).

use std::io::{BufRead as _, BufReader};
#[cfg(windows)]
use std::os::windows::process::CommandExt as _;
use std::process::{Child, Command};
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use crate::ready::{HostEndpoint, parse_ready};

/// node.exe — console-binary: без флага из GUI-шелла выскочит консоль.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const CREATE_SUSPENDED: u32 = 0x0000_0004;
/// How often the wait looks at the process while no line arrives.
const POLL: Duration = Duration::from_millis(200);
/// After the host exits, READY lines still in its pipe get this long.
const EXIT_DRAIN: Duration = Duration::from_secs(1);

/// How a run ended.
#[derive(Debug)]
pub struct Outcome {
    /// Time from the first READY to the end; None if READY never came.
    pub ready_for: Option<Duration>,
    pub reason: String,
}

/// Spawn `command` so that it runs only after `attach` has accepted it (on
/// Windows: started suspended, put in the job, then resumed). A refused
/// attach ends the process before it ran and fails the start.
pub fn start_owned(
    command: &mut Command,
    attach: impl FnOnce(&Child) -> Result<(), String>,
) -> Result<Child, String> {
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
    let mut child = command
        .spawn()
        .map_err(|e| format!("failed to spawn kamin-host (is `node` on PATH?): {e}"))?;
    let owned = attach(&child).and_then(|()| resume(&child));
    if let Err(err) = owned {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("kamin-host not started: {err}"));
    }
    Ok(child)
}

#[cfg(windows)]
fn resume(child: &Child) -> Result<(), String> {
    crate::job::resume(child.id())
}

#[cfg(not(windows))]
fn resume(_child: &Child) -> Result<(), String> {
    Ok(())
}

/// Wait for the run to end. READY lines go to `on_ready`. Without READY
/// within `handshake` the process is ended and the run reported as failed.
#[allow(
    clippy::print_stderr,
    reason = "process supervisor forwards child diagnostics until a logger is injected"
)]
pub fn supervise(
    mut child: Child,
    handshake: Duration,
    on_ready: &dyn Fn(HostEndpoint),
) -> Outcome {
    // stderr хоста → наш лог (у него нет консоли — CREATE_NO_WINDOW)
    if let Some(stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                eprintln!("[kamin-host] {line}");
            }
        });
    }
    let (ready_tx, ready_rx) = channel::<HostEndpoint>();
    if let Some(stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some(endpoint) = parse_ready(&line)
                    && ready_tx.send(endpoint).is_err()
                {
                    break;
                }
            }
        });
    }
    let started = Instant::now();
    let mut ready_at: Option<Instant> = None;
    let take = |endpoint: HostEndpoint, ready_at: &mut Option<Instant>| {
        ready_at.get_or_insert_with(Instant::now);
        on_ready(endpoint);
    };
    loop {
        match ready_rx.recv_timeout(POLL) {
            Ok(endpoint) => take(endpoint, &mut ready_at),
            // The pipe closed: keep waiting on the process itself.
            Err(RecvTimeoutError::Disconnected) => std::thread::sleep(POLL),
            Err(RecvTimeoutError::Timeout) => {}
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                // Output still in the pipe gets a short grace; a descendant
                // holding the pipe open cannot extend it.
                let drain_until = Instant::now() + EXIT_DRAIN;
                while let Some(left) = drain_until.checked_duration_since(Instant::now())
                    && let Ok(endpoint) = ready_rx.recv_timeout(left)
                {
                    take(endpoint, &mut ready_at);
                }
                return Outcome {
                    ready_for: ready_at.map(|at| at.elapsed()),
                    reason: format!("kamin-host exited: {status}"),
                };
            }
            Ok(None) => {}
            Err(err) => {
                let _ = child.kill();
                return Outcome {
                    ready_for: ready_at.map(|at| at.elapsed()),
                    reason: format!("kamin-host wait failed: {err}"),
                };
            }
        }
        if ready_at.is_none() && started.elapsed() >= handshake {
            let _ = child.kill();
            let _ = child.wait();
            return Outcome {
                ready_for: None,
                reason: format!("kamin-host did not report READY within {handshake:?}; stopped it"),
            };
        }
    }
}

#[cfg(test)]
#[path = "child_tests.rs"]
mod tests;
