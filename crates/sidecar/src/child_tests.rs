//! The real process path, with this test binary re-run as a fake host.

use super::*;
use std::process::Stdio;
use std::sync::{Arc, Mutex};

const FAKE_HOST: &str = "KAMIN_SIDECAR_FAKE_HOST";

/// Not a test of its own: the body of the fake host when re-run with
/// `KAMIN_SIDECAR_FAKE_HOST` set. `silent` never reports READY,
/// `ready-exit` reports READY and exits, `marker:<path>` writes the file and
/// waits, `stdin` exits when its stdin closes.
#[test]
#[allow(
    clippy::print_stdout,
    clippy::disallowed_methods,
    reason = "the fake host speaks on stdout and reads its mode from the environment, like kamin-host"
)]
fn fake_host() {
    let Ok(mode) = std::env::var(FAKE_HOST) else {
        return;
    };
    if mode.starts_with("ready-") {
        // The harness has printed "test … ... " without a line break.
        println!();
        println!(
            r#"{{"kind":"evt","channel":"kamin-host:ready","payload":{{"wsPort":4100,"wsToken":"t"}}}}"#
        );
        if mode == "ready-fail" {
            std::process::exit(1);
        }
        return;
    }
    if let Some(path) = mode.strip_prefix("stdin:") {
        let mut said = std::fs::File::create(path).unwrap();
        let _ = std::io::copy(&mut std::io::stdin(), &mut said);
        return;
    }
    if let Some(path) = mode.strip_prefix("marker:") {
        std::fs::write(path, "ran").unwrap();
    }
    std::thread::sleep(Duration::from_secs(30));
}

fn fake(mode: &str) -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args([
            "--exact",
            "child::tests::fake_host",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(FAKE_HOST, mode)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    command
}

/// Run `supervise` on its own thread so a hang fails the test instead of the suite.
fn supervise_within(
    child: Child,
    handshake: Duration,
    limit: Duration,
) -> (Outcome, Vec<HostEndpoint>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (tx, rx) = channel();
    let record = seen.clone();
    std::thread::spawn(move || {
        let outcome = supervise(child, handshake, &move |endpoint| {
            record.lock().unwrap().push(endpoint);
        });
        let _ = tx.send(outcome);
    });
    let outcome = rx.recv_timeout(limit).expect("supervise did not return");
    let seen = seen.lock().unwrap().clone();
    (outcome, seen)
}

#[test]
fn a_live_host_without_ready_is_stopped_at_the_handshake_deadline() {
    let child = start_owned(&mut fake("silent"), |_| Ok(())).unwrap();
    let pid = child.id();
    let (outcome, seen) =
        supervise_within(child, Duration::from_millis(500), Duration::from_secs(10));
    assert!(
        outcome.reason.contains("did not report READY"),
        "{}",
        outcome.reason
    );
    assert!(outcome.ready_for.is_none());
    assert!(seen.is_empty());
    assert!(!process_alive(pid), "the silent host was not stopped");
}

#[test]
fn a_host_that_reports_ready_and_exits_is_reported_with_its_uptime() {
    let child = start_owned(&mut fake("ready-exit"), |_| Ok(())).unwrap();
    let (outcome, seen) = supervise_within(child, Duration::from_secs(30), Duration::from_secs(30));
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].port, 4100);
    assert!(
        outcome
            .ready_for
            .is_some_and(|up| up < Duration::from_secs(30))
    );
    assert!(outcome.reason.contains("exited"), "{}", outcome.reason);
}

#[test]
fn stop_lets_the_host_exit_by_itself_also_when_it_starts_late() {
    for stop_first in [false, true] {
        let said =
            std::env::temp_dir().join(format!("kamin-stop-{}-{stop_first}", std::process::id()));
        let mode = format!("stdin:{}", said.display());
        let state = crate::HostState::default();
        if stop_first {
            state.stop(Duration::ZERO, crate::Leaving::Closed);
        }
        let mut child = start_owned(fake(&mode).stdin(Stdio::piped()), |_| Ok(())).unwrap();
        state.hold_stdin(&mut child);
        if !stop_first {
            assert!(!state.stopping());
            std::thread::sleep(Duration::from_millis(300));
            assert!(child.try_wait().unwrap().is_none(), "the host left early");
            state.stop(Duration::ZERO, crate::Leaving::Update);
        }
        assert!(state.stopping());
        let (outcome, _) =
            supervise_within(child, Duration::from_secs(20), Duration::from_secs(25));
        assert!(outcome.reason.contains("exited"), "{}", outcome.reason);
        let heard = std::fs::read_to_string(&said).unwrap();
        assert_eq!(heard.contains("\"update\""), !stop_first, "{heard}");
        let _ = std::fs::remove_file(said);
    }
}

#[test]
fn a_host_that_gave_up_a_save_does_not_count_as_saved() {
    for (mode, clean) in [("ready-exit", true), ("ready-fail", false)] {
        let state = crate::HostState::default();
        let mut child = start_owned(&mut fake(mode), |_| Ok(())).unwrap();
        state.hold_stdin(&mut child);
        let running = state.stop(Duration::ZERO, crate::Leaving::Closed);
        assert_eq!(running, crate::Stopped::Running);
        let (outcome, _) =
            supervise_within(child, Duration::from_secs(20), Duration::from_secs(25));
        assert_eq!(outcome.clean, clean, "{}", outcome.reason);
        state.host_ended(outcome.clean);
        let ended = state.stop(Duration::ZERO, crate::Leaving::Closed);
        assert_eq!(ended == crate::Stopped::Clean, clean, "{ended:?}");
    }
}

#[cfg(windows)]
#[test]
fn a_refused_attach_stops_the_host_before_it_runs() {
    let marker = std::env::temp_dir().join(format!("kamin-sidecar-marker-{}", std::process::id()));
    let _ = std::fs::remove_file(&marker);
    let started = start_owned(&mut fake(&format!("marker:{}", marker.display())), |_| {
        Err("job refused".into())
    });
    let error = started.err().expect("the start must fail");
    assert!(error.contains("job refused"), "{error}");
    std::thread::sleep(Duration::from_millis(1500));
    assert!(
        !marker.exists(),
        "the host ran although it was not in the job"
    );
}

#[cfg(windows)]
#[test]
fn an_accepted_attach_lets_the_host_run() {
    let marker = std::env::temp_dir().join(format!("kamin-sidecar-run-{}", std::process::id()));
    let _ = std::fs::remove_file(&marker);
    let mut child = start_owned(&mut fake(&format!("marker:{}", marker.display())), |_| {
        Ok(())
    })
    .unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    while !marker.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
    assert!(marker.exists(), "the resumed host never ran");
    let _ = std::fs::remove_file(&marker);
}

#[cfg(windows)]
#[test]
fn the_profile_stays_busy_until_the_last_host_exits() {
    use std::os::windows::fs::OpenOptionsExt as _;
    let name = format!("host-profile-{}", std::process::id());
    let path = std::env::temp_dir().join(name);
    let open = || {
        std::fs::File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .share_mode(1)
            .open(&path)
    };
    let file = open().unwrap();
    let mut child = start_owned(&mut fake("silent"), |child| {
        crate::job::hold_profile(child, &file)
    })
    .unwrap();
    drop(file);
    let refused = open().is_err();
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(refused);
    drop(open().unwrap());
    std::fs::remove_file(path).unwrap();
}

#[cfg(windows)]
fn process_alive(pid: u32) -> bool {
    let out = Command::new("tasklist")
        .args(["/FI", &format!("PID eq {pid}"), "/NH"])
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).contains(&pid.to_string())
}

#[cfg(not(windows))]
fn process_alive(pid: u32) -> bool {
    std::path::Path::new(&format!("/proc/{pid}")).exists()
}
