use super::*;

#[test]
fn the_check_runs_off_the_caller_thread_and_ignores_repeat_clicks() {
    let (tx, rx) = smol::channel::unbounded();
    let (seen_tx, seen_rx) = std::sync::mpsc::channel();
    let caller = std::thread::current().id();
    let started = std::time::Instant::now();
    assert!(start_with(tx.clone(), move || {
        std::thread::sleep(Duration::from_millis(300));
        let _ = seen_tx.send(std::thread::current().id());
        Outcome::UpToDate
    }));
    // Returns at once; the slow work is still running.
    assert!(started.elapsed() < Duration::from_millis(100));
    assert!(is_checking());
    assert!(!start_with(tx, || Outcome::UpToDate));
    let worker = seen_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_ne!(worker, caller);
    let event = smol::block_on(rx.recv()).unwrap();
    assert!(matches!(event, ShellEvent::Toast(t) if t.message == "You are up to date"));
    assert!(!is_checking());
}
