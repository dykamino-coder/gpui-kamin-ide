use super::*;
use std::{sync::mpsc::channel, thread};

#[test]
fn launch_guard_busy_profile_has_a_total_deadline() {
    let path = crate::test_temp::dir("hung-exit").join("closing.lock");
    let held = prepare(&path).unwrap();
    held.try_lock().unwrap();
    let (tx, rx) = channel();
    let worker = thread::spawn(move || {
        tx.send(bounded(
            &path,
            Instant::now() + Duration::from_millis(30),
            || {},
        ))
        .unwrap();
    });
    let result = rx.recv_timeout(Duration::from_secs(2));
    drop(held);
    worker.join().unwrap();
    assert_eq!(result.unwrap().unwrap_err().kind(), io::ErrorKind::TimedOut);
}

#[test]
fn launch_guard_two_folders_start_once_and_forward_the_other() {
    use std::io::{BufRead as _, Write as _};
    let dir = crate::test_temp::dir("two-launches");
    let closing = dir.join("closing.lock");
    let held = prepare(&closing).unwrap();
    held.try_lock().unwrap();
    let addr = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let (ready, both) = channel();
    let (results, rx) = channel();
    let mut workers = Vec::new();
    for folder in ["one", "two"] {
        let (ready, results, closing) = (ready.clone(), results.clone(), closing.clone());
        workers.push(thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(5);
            bounded(&closing, deadline, || ready.send(()).unwrap()).unwrap();
            let guard = turn(&closing, deadline).unwrap();
            let to = crate::win_integration::instance::Running {
                pid: std::process::id(),
                port: addr.port(),
                key: "ours".into(),
            };
            let forwarded = crate::win_integration::forward_to(&to, Some(Path::new(folder)));
            results.send((folder, forwarded, guard)).unwrap();
        }));
    }
    for _ in 0..2 {
        both.recv_timeout(Duration::from_secs(5)).unwrap();
    }
    drop(held);
    let (first, sent, guard) = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(!sent);
    assert!(
        turn(&closing, Instant::now()).is_err(),
        "Reserve the free port through listener startup"
    );
    let listener = std::net::TcpListener::bind(addr).unwrap();
    drop(guard);
    let (ack, received) = channel();
    thread::spawn(move || {
        let (socket, _) = listener.accept().unwrap();
        let mut line = String::new();
        std::io::BufReader::new(&socket)
            .read_line(&mut line)
            .unwrap();
        writeln!(&socket, "{{\"ok\":true,\"instance\":\"ours\"}}").unwrap();
        ack.send(serde_json::from_str::<serde_json::Value>(&line).unwrap())
            .unwrap();
    });
    let (second, sent, _) = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(sent);
    assert_ne!(first, second);
    assert_eq!(
        received.recv_timeout(Duration::from_secs(5)).unwrap()["path"],
        second
    );
    for worker in workers {
        worker.join().unwrap();
    }
}
