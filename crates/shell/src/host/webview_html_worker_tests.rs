//! Предел завершения и свёртка конкурентных повторов через настоящий worker.
use super::super::tests::{pages, pause};
use super::*;

#[test]
fn session_query_waits_for_earlier_jobs_and_leaves_the_worker_running() {
    let jobs = start_worker(pages("session-query"));
    let (entered, resume) = pause(&jobs);
    entered.recv_timeout(Duration::from_secs(3)).unwrap();
    let (tx, rx) = mpsc::channel();
    jobs.send(Job::FlushStates(Some(tx))).unwrap();
    assert_eq!(
        rx.recv_timeout(Duration::from_millis(20)),
        Err(mpsc::RecvTimeoutError::Timeout)
    );
    resume.send(()).unwrap();
    rx.recv_timeout(Duration::from_secs(3)).unwrap();
    let (entered, resume) = pause(&jobs);
    entered.recv_timeout(Duration::from_secs(3)).unwrap();
    resume.send(()).unwrap();
    assert!(jobs.shutdown());
}

#[test]
fn host_audit_r7_b3_shutdown_is_bounded_when_worker_is_blocked() {
    let jobs = start_worker(pages("r7-shutdown"));
    let (entered, resume) = pause(&jobs);
    entered.recv_timeout(Duration::from_secs(3)).unwrap();
    // The worker is let go only after a shutdown that waits for it has failed.
    let (over, wait) = mpsc::channel();
    let release = std::thread::spawn(move || {
        let bounded = wait.recv_timeout(Duration::from_secs(60)).is_ok();
        let _ = resume.send(());
        bounded
    });
    assert!(
        !jobs.shutdown(),
        "blocked worker reported a completed archive"
    );
    let _ = over.send(());
    assert!(release.join().unwrap(), "blocked worker held shutdown");
}

#[test]
fn host_audit_r7_b5_retry_and_concurrent_forget_share_one_queue_reducer() {
    let pages = pages("r7-retry-merge");
    // A directory in the place of the file cannot be removed as a file.
    let blocked = super::super::state_path(&pages.root, "view");
    std::fs::create_dir_all(&blocked).unwrap();
    let jobs = start_worker(pages);
    let (entered, resume) = pause(&jobs);
    entered.recv_timeout(Duration::from_secs(3)).unwrap();
    jobs.forget("view");
    let (failed, proceed) = pause(&jobs);
    resume.send(()).unwrap();
    failed.recv_timeout(Duration::from_secs(3)).unwrap();
    // The removal is now in worker-local retries; ask again during that batch.
    jobs.forget("view");
    let (merged, finish) = pause(&jobs);
    proceed.send(()).unwrap();
    merged.recv_timeout(Duration::from_secs(3)).unwrap();
    finish.send(()).unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    let count = loop {
        let count = jobs
            .pending
            .lock()
            .unwrap()
            .iter()
            .filter(|job| matches!(job, Job::Forget(id) if id == "view"))
            .count();
        if count > 0 || Instant::now() >= deadline {
            break count;
        }
        std::thread::sleep(Duration::from_millis(1));
    };
    std::fs::remove_dir(&blocked).unwrap();
    jobs.shutdown();
    assert_eq!(count, 1, "the retry kept a second removal of one form");
}

fn trims(root: &std::path::Path) -> usize {
    super::super::retention::TRIMS
        .lock()
        .unwrap()
        .get(root)
        .copied()
        .unwrap_or(0)
}

#[test]
fn host_audit_r7_7_b3_an_idle_worker_does_not_walk_the_page_history() {
    let pages = pages("r7-idle-trim");
    let root = pages.root.clone();
    let jobs = start_worker(pages);
    std::thread::sleep(Duration::from_millis(1100));
    assert_eq!(
        trims(&root),
        0,
        "the idle worker woke up to trim the history"
    );
    jobs.send(Job::Restore("view".into())).unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    while trims(&root) == 0 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    // The batch is done once its last trim has run.
    std::thread::sleep(Duration::from_millis(300));
    let after_work = trims(&root);
    assert!(after_work > 0, "a batch of jobs keeps the history bounded");
    std::thread::sleep(Duration::from_millis(1100));
    assert_eq!(
        trims(&root),
        after_work,
        "trim kept running with nothing to do"
    );
    jobs.shutdown();
}
