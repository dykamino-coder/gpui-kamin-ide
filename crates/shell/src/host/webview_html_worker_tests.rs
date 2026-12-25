//! Предел завершения и свёртка конкурентных повторов через настоящий worker.
use super::*;

fn cache(label: &str) -> Arc<HtmlCache> {
    Arc::new(HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        recent: Mutex::default(),
        root: crate::test_temp::dir(&format!("kamin-r7-{label}")),
    })
}

fn pause(jobs: &Queue) -> (mpsc::Receiver<()>, mpsc::Sender<()>) {
    let (entered, wait) = mpsc::channel();
    let (resume, paused) = mpsc::channel();
    jobs.send(Job::Pause(entered, paused)).unwrap();
    (wait, resume)
}

#[test]
fn host_audit_r7_b3_shutdown_is_bounded_when_worker_is_blocked() {
    let jobs = start_worker(cache("shutdown"));
    let (entered, resume) = pause(&jobs);
    entered.recv_timeout(Duration::from_secs(3)).unwrap();
    // The worker is let go only after a shutdown that waits for it has failed.
    let (over, wait) = mpsc::channel();
    let release = std::thread::spawn(move || {
        let bounded = wait.recv_timeout(Duration::from_secs(60)).is_ok();
        let _ = resume.send(());
        bounded
    });
    jobs.shutdown();
    let _ = over.send(());
    assert!(release.join().unwrap(), "blocked worker held shutdown");
}

#[test]
fn host_audit_r7_b5_retry_and_concurrent_save_share_one_queue_reducer() {
    let cache = cache("retry-merge");
    std::fs::create_dir_all(&cache.root).unwrap();
    let blocked = cache.root.join("webview-html-v3");
    std::fs::write(&blocked, "not a directory").unwrap();
    let mut stamp = cache.begin("view", "/owner", "g").unwrap();
    stamp.revision = 1;
    assert!(cache.accept("view", &stamp, "latest", || {}));
    let jobs = start_worker(cache.clone());
    let (entered, resume) = pause(&jobs);
    entered.recv_timeout(Duration::from_secs(3)).unwrap();
    jobs.send(Job::Save("view".into())).unwrap();
    let (failed, proceed) = pause(&jobs);
    resume.send(()).unwrap();
    failed.recv_timeout(Duration::from_secs(3)).unwrap();
    // A Save is now in worker-local retries; publish during that batch.
    jobs.send(Job::Save("view".into())).unwrap();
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
            .filter(|job| matches!(job, Job::Save(id) if id == "view"))
            .count();
        if count > 0 || Instant::now() >= deadline {
            break count;
        }
        std::thread::sleep(Duration::from_millis(1));
    };
    std::fs::remove_file(&blocked).unwrap();
    jobs.shutdown();
    assert_eq!(
        count, 1,
        "retry merge retained duplicate Saves for one owner"
    );
    assert_eq!(
        cache.read_html("view", "/owner").unwrap().as_deref(),
        Some("latest")
    );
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
    let cache = cache("idle-trim");
    let root = cache.root.clone();
    let jobs = start_worker(cache);
    std::thread::sleep(Duration::from_millis(1100));
    assert_eq!(
        trims(&root),
        0,
        "the idle worker woke up to trim the history"
    );
    jobs.send(Job::Save("view".into())).unwrap();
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
