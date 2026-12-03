//! Дисковая часть того же инварианта, что проверяется скрытыми панелями.
use super::*;

pub(crate) fn verify_cache_revisions() {
    let root = std::env::temp_dir().join(format!("kamin-host-audit-{}", std::process::id()));
    let cache = Arc::new(HtmlCache {
        current: Mutex::default(),
        root,
    });
    let id = "hidden/view";
    let first = cache.begin(id, "extension/a", "first").unwrap();
    let mut latest = first;
    latest.revision = 1;
    assert!(cache.accept(id, &latest, || {}));
    cache.save(id, &latest, "old").unwrap();
    let older = latest.clone();
    latest.revision = 2;
    assert!(cache.accept(id, &latest, || {}));
    cache.save(id, &latest, "latest").unwrap();
    cache.save(id, &older, "stale completion").unwrap();
    assert!(cache.begin(id, "extension/a", "first").is_none());
    assert!(!cache.accept(id, &older, || panic!("stale revision")));
    let next = cache.begin(id, "extension/a", "next").unwrap();
    assert!(!cache.accept(id, &latest, || panic!("old generation")));
    let (tx, rx) = smol::channel::unbounded();
    cache.load(id, &next, &tx).unwrap();
    assert!(
        matches!(rx.try_recv().unwrap(), ShellEvent::Term(TermEvent::WebviewHtml(_, html)) if html.ends_with("latest"))
    );
    let live = Stamp {
        revision: 1,
        ..next.clone()
    };
    assert!(cache.accept(id, &live, || {}));
    cache.load(id, &next, &tx).unwrap();
    assert!(rx.try_recv().is_err(), "late disk read overwrote live HTML");
    let path = cache.path(id, "extension/a");
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    assert!(cache.save(id, &live, "failed replacement").is_err());
    let saved: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(
        saved["html"], "latest",
        "write failure destroyed last readable HTML"
    );
    // A directory cannot be read as a snapshot. An obsolete load must not
    // touch it when the current HTML revision is already in memory.
    std::fs::rename(&path, path.with_extension("previous")).unwrap();
    std::fs::create_dir(&path).unwrap();
    cache
        .load(id, &next, &tx)
        .expect("obsolete load attempted disk I/O");
    for _ in 0..10 {
        assert!(
            cache.begin(id, "extension/a", "next").is_none(),
            "switch queued an unnecessary disk load"
        );
    }
    let jobs = start_worker(cache.clone());
    let (entered, waiting) = mpsc::channel();
    let (_resume, paused) = mpsc::channel();
    jobs.send(Job::Pause(entered, paused)).unwrap();
    waiting
        .recv_timeout(std::time::Duration::from_secs(2))
        .unwrap();
    let (published, publication) = mpsc::channel();
    let publishing_cache = cache.clone();
    let publishing_id = id.to_string();
    let publishing_tx = tx.clone();
    let publishing_stamp = Stamp {
        revision: 2,
        ..live
    };
    std::thread::spawn(move || {
        let accepted = publishing_cache.accept(&publishing_id, &publishing_stamp, || {
            jobs.send(Job::Save(
                publishing_id.clone(),
                publishing_stamp.clone(),
                "visible while disk is blocked".into(),
            ))
            .unwrap();
            publish(
                &publishing_tx,
                &publishing_id,
                "visible while disk is blocked".into(),
            );
        });
        published.send(accepted).unwrap();
    });
    assert!(
        publication
            .recv_timeout(std::time::Duration::from_millis(100))
            .expect("disk worker blocked UI publication")
    );
    assert!(
        matches!(rx.try_recv().unwrap(), ShellEvent::Term(TermEvent::WebviewHtml(_, html)) if html.ends_with("visible while disk is blocked"))
    );
    let other = cache.begin(id, "extension/b", "next").unwrap();
    cache.load(id, &other, &tx).unwrap();
    assert!(
        rx.try_recv().is_err(),
        "another provider reused the snapshot"
    );
    assert_ne!(cache.path("a/b", "c"), cache.path("a", "b/c"));
}
