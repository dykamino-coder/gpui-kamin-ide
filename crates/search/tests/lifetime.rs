//! The process never outlives its use: it exits after the idle time and as
//! soon as its stdin closes, which is what the OS does to the pipe when the
//! extension host ends or is killed.

use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

fn spawn(idle_ms: u64) -> Child {
    Command::new(env!("CARGO_BIN_EXE_kamin-search"))
        .args(["--idle-ms", &idle_ms.to_string()])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("kamin-search starts")
}

/// The exit status within `limit`, killing the process otherwise.
fn exits_within(child: &mut Child, limit: Duration) -> Option<std::process::ExitStatus> {
    let start = Instant::now();
    while start.elapsed() < limit {
        if let Some(status) = child.try_wait().expect("the process can be waited on") {
            return Some(status);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}

#[test]
fn exits_after_the_idle_time_with_stdin_still_open() {
    let mut child = spawn(300);
    let mut stdin = child.stdin.take().expect("piped stdin");
    let dir = std::env::temp_dir();
    let request = format!(
        "{{\"id\":1,\"args\":[\"--files\",\"--null\",\"--no-config\",\"--max-depth\",\"0\",\"--\",{}],\"cwd\":{}}}\n",
        serde_json::to_string(&dir.display().to_string()).expect("json"),
        serde_json::to_string(&dir.display().to_string()).expect("json"),
    );
    stdin
        .write_all(request.as_bytes())
        .expect("request written");
    let mut header = String::new();
    BufReader::new(child.stdout.take().expect("piped stdout"))
        .read_line(&mut header)
        .expect("answer read");
    assert!(header.contains("\"id\":1"), "{header}");
    let status = exits_within(&mut child, Duration::from_secs(10));
    assert!(
        status.is_some_and(|s| s.success()),
        "still running 10 s after a 300 ms idle time: {status:?}"
    );
    drop(stdin);
}

#[test]
fn exits_when_its_host_goes_away() {
    // Ten idle minutes: only the closed pipe can end it here.
    let mut child = spawn(600_000);
    drop(child.stdin.take());
    let status = exits_within(&mut child, Duration::from_secs(10));
    assert!(
        status.is_some_and(|s| s.success()),
        "still running 10 s after stdin closed: {status:?}"
    );
}

#[test]
fn completes_a_backpressured_reply_before_becoming_idle() {
    let path = std::env::temp_dir().join(format!(
        "kamin-search-backpressure-{}.txt",
        std::process::id()
    ));
    let body = b"matched line\n".repeat(256 * 1024);
    std::fs::write(&path, &body).unwrap();
    let mut child = spawn(300);
    let request = serde_json::json!({"id": 1, "cwd": path.parent(),
        "args": ["--no-config", "-e", "matched", "--", path]});
    writeln!(child.stdin.as_mut().unwrap(), "{request}").unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let mut line = String::new();
    stdout.read_line(&mut line).unwrap();
    let header: serde_json::Value = serde_json::from_str(&line).unwrap();
    assert_eq!(header["stdoutLen"], body.len());
    std::thread::sleep(Duration::from_millis(750));
    let mut actual = vec![0; body.len()];
    stdout.read_exact(&mut actual).unwrap();
    assert_eq!(actual.as_slice(), body.as_slice());
    assert!(exits_within(&mut child, Duration::from_secs(10)).is_some_and(|s| s.success()));
    std::fs::remove_file(path).unwrap();
}

#[cfg(windows)]
#[test]
fn a_watching_process_ends_with_its_host_and_not_before() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_kamin-search"))
        .args(["--watch", "--idle-ms", "100"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let root = std::env::temp_dir().join(format!("kamin-watch-host-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    // Values, not text: the order of keys depends on the features other crates of a build turn on.
    let mut answers = BufReader::new(child.stdout.take().unwrap())
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(&line.unwrap()).unwrap());
    let ready = serde_json::json!({ "watch": 1, "event": "ready" });
    let mut ask =
        |line: serde_json::Value| writeln!(child.stdin.as_mut().unwrap(), "{line}").unwrap();
    ask(serde_json::json!({ "watch": 1, "root": root, "names": ["skills"] }));
    assert_eq!(answers.next().unwrap(), ready);
    std::thread::sleep(Duration::from_millis(400));
    // Other names for the same watch, then a change under them.
    ask(serde_json::json!({ "watch": 1, "root": root, "names": ["agents"] }));
    assert_eq!(answers.next().unwrap(), ready);
    std::fs::create_dir(root.join("skills")).unwrap();
    std::fs::create_dir(root.join("agents")).unwrap();
    assert_eq!(
        answers.next().unwrap(),
        serde_json::json!({ "watch": 1, "event": "changed" })
    );
    assert!(child.try_wait().unwrap().is_none(), "an idle watch goes on");
    drop(child.stdin.take());
    assert!(exits_within(&mut child, Duration::from_secs(10)).is_some_and(|s| s.success()));
    std::fs::remove_dir_all(root).unwrap();
}
