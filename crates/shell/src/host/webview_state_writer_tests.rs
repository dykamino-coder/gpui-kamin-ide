use super::*;

const RETRY: Duration = Duration::from_millis(20);
const IDLE: Duration = Duration::from_millis(100);
const DEADLINE: Duration = Duration::from_secs(5);

#[test]
fn clean_writer_parks_and_resumes_on_next_snapshot() {
    let (wake, rx) = mpsc::sync_channel(1);
    let (observed, calls) = mpsc::channel();
    let worker = std::thread::spawn(move || {
        let mut count = 0;
        run_writer(rx, RETRY, || {
            count += 1;
            observed.send(count).unwrap();
            false
        });
        count
    });
    wake.send(()).unwrap();
    assert_eq!(calls.recv_timeout(DEADLINE).unwrap(), 1);
    let idle = calls.recv_timeout(IDLE);
    if idle.is_ok() {
        drop(wake);
        let count = worker.join().unwrap();
        panic!("clean writer woke without a snapshot: callbacks={count}, observed={idle:?}");
    }
    assert_eq!(idle, Err(mpsc::RecvTimeoutError::Timeout));
    wake.send(()).unwrap();
    assert_eq!(calls.recv_timeout(DEADLINE).unwrap(), 2);
    drop(wake);
    assert_eq!(worker.join().unwrap(), 2);
}

#[test]
fn dirty_writer_retries_until_ack_then_parks() {
    let (wake, rx) = mpsc::sync_channel(1);
    let (observed, calls) = mpsc::channel();
    let worker = std::thread::spawn(move || {
        let mut count = 0;
        run_writer(rx, RETRY, || {
            count += 1;
            observed.send(count).unwrap();
            count == 1
        });
        count
    });
    wake.send(()).unwrap();
    assert_eq!(calls.recv_timeout(DEADLINE).unwrap(), 1);
    assert_eq!(calls.recv_timeout(DEADLINE).unwrap(), 2);
    let idle = calls.recv_timeout(IDLE);
    drop(wake);
    let count = worker.join().unwrap();
    assert_eq!(
        idle,
        Err(mpsc::RecvTimeoutError::Timeout),
        "callbacks={count}"
    );
    assert_eq!(count, 2);
}
