//! Дисковая часть того же инварианта, что проверяется скрытыми панелями.
use super::*;
use serde_json::Value;

pub(crate) fn verify_cache_revisions() {
    let root = crate::test_temp::dir("kamin-host-audit");
    let cache = Arc::new(HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        recent: Mutex::default(),
        root,
    });
    let id = "hidden/view";
    let first = cache.begin(id, "extension/a", "first").unwrap();
    let mut latest = first;
    latest.revision = 1;
    assert!(cache.accept(id, &latest, "old", || {}));
    cache.save(id, &latest, "old").unwrap();
    let older = latest.clone();
    latest.revision = 2;
    assert!(cache.accept(id, &latest, "latest", || {}));
    cache.save(id, &latest, "latest").unwrap();
    cache.save(id, &older, "stale completion").unwrap();
    assert!(cache.begin(id, "extension/a", "first").is_none());
    assert!(!cache.accept(id, &older, "stale", || panic!("stale revision")));
    let next = cache.begin(id, "extension/a", "next").unwrap();
    assert!(!cache.accept(id, &latest, "stale", || panic!("old generation")));
    let (tx, rx) = smol::channel::unbounded();
    cache.load(id, &next, &tx).unwrap();
    assert!(
        matches!(rx.try_recv().unwrap(), ShellEvent::Term(TermEvent::WebviewHtml(_, html)) if html.ends_with("latest"))
    );
    let live = Stamp {
        revision: 1,
        ..next.clone()
    };
    assert!(cache.accept(id, &live, "live", || {}));
    cache.load(id, &next, &tx).unwrap();
    assert!(rx.try_recv().is_err(), "late disk read overwrote live HTML");
    let path = cache.path(id, "extension/a");
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    assert!(cache.save(id, &live, "live").is_err());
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
        let accepted = publishing_cache.accept(
            &publishing_id,
            &publishing_stamp,
            "visible while disk is blocked",
            || {
                jobs.send(Job::Save(publishing_id.clone())).unwrap();
                publish(
                    &publishing_tx,
                    &publishing_id,
                    "visible while disk is blocked".into(),
                );
            },
        );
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

#[test]
fn host_audit_generation_change_preserves_accepted_html_before_disk_catches_up() {
    let cache = Arc::new(HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        recent: Mutex::default(),
        root: crate::test_temp::dir("kamin-host-generation"),
    });
    let id = "generation/view";
    let mut a = cache.begin(id, "owner", "first").unwrap();
    a.revision = 1;
    assert!(cache.accept(id, &a, "A", || {}));
    cache.save(id, &a, "A").unwrap();
    let jobs = start_worker(cache.clone());
    let (entered, waiting) = mpsc::channel();
    let (resume, paused) = mpsc::channel();
    jobs.send(Job::Pause(entered, paused)).unwrap();
    waiting
        .recv_timeout(std::time::Duration::from_secs(2))
        .unwrap();
    let b = Stamp { revision: 2, ..a };
    assert!(cache.accept(id, &b, "B", || {
        jobs.send(Job::Save(id.into())).unwrap();
    }));
    let next = cache.begin(id, "owner", "second").unwrap();
    let (tx, rx) = smol::channel::unbounded();
    cache.load(id, &next, &tx).unwrap();
    assert!(
        matches!(rx.try_recv().unwrap(), ShellEvent::Term(TermEvent::WebviewHtml(_, html)) if html.ends_with('B'))
    );
    resume.send(()).unwrap();
    // Saving the accepted B is independent of the new provider generation.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    let path = cache.path(id, "owner");
    loop {
        // A failed read says what the directory held at that moment: the
        // snapshot is written before the worker starts and only replaced by
        // rename, so a missing file is a fact to explain, not a wait.
        let text = std::fs::read_to_string(&path).unwrap_or_else(|error| {
            let listing: Vec<_> = std::fs::read_dir(path.parent().unwrap())
                .map(|dir| dir.flatten().map(|entry| entry.file_name()).collect())
                .unwrap_or_default();
            panic!(
                "read {}: {error} ({:?}); directory holds {listing:?}",
                path.display(),
                error.kind()
            )
        });
        let saved: Value = serde_json::from_str(&text).unwrap();
        if saved["html"] == "B" {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "worker discarded accepted B after respawn"
        );
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

#[test]
fn host_audit_cold_html_precedes_registration_and_forget_is_owner_scoped() {
    let root = crate::test_temp::dir("kamin-host-cold");
    let cache = HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        recent: Mutex::default(),
        root: root.clone(),
    };
    let id = "cold/view";
    let installation = root.join("extension");
    std::fs::create_dir_all(&installation).unwrap();
    std::fs::write(installation.join("package.json"), "{}").unwrap();
    let provider = installation.to_str().unwrap();
    let mut stamp = cache.begin(id, provider, "first").unwrap();
    stamp.revision = 1;
    assert!(cache.accept(id, &stamp, "saved document", || {}));
    cache.save(id, &stamp, "saved document").unwrap();
    let cold = HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        recent: Mutex::default(),
        root,
    };
    let stamp = cold.cold(id, provider).unwrap();
    let (tx, rx) = smol::channel::unbounded();
    cold.load(id, &stamp, &tx).unwrap();
    assert!(
        matches!(rx.try_recv().unwrap(), ShellEvent::Term(TermEvent::WebviewHtml(_, html)) if html.ends_with("saved document"))
    );
    assert!(!cold.forget(id, "foreign/owner", || panic!("foreign owner")));
    assert_eq!(cold.current.lock().unwrap().get(id), Some(&stamp));
    let live = cold.begin(id, provider, "live").unwrap();
    assert!(cold.publish_resident(id, &live, &tx));
    assert!(
        matches!(rx.try_recv().unwrap(), ShellEvent::Term(TermEvent::WebviewHtml(_, html)) if html.ends_with("saved document")),
        "registration lost the disk-loaded page already shown in this session"
    );
    assert!(cold.cold(id, "outdated/inventory").is_none());
    assert_eq!(cold.current.lock().unwrap().get(id), Some(&live));
    let mut resolution = super::super::view_resolution::ViewResolution::default();
    resolution.accept_html(id, "saved");
    assert!(cold.forget(id, provider, || resolution.forget(id)));
    assert!(!resolution.is_requested(id));
    assert!(
        resolution.accept_html(id, "saved"),
        "forgotten HTML was retained"
    );
    assert!(cold.current.lock().unwrap().is_empty());
    assert!(cold.latest.lock().unwrap().is_empty());
    assert!(super::super::webview_state::bootstrap(id).is_empty());
    cold.load(id, &live, &tx).unwrap();
    assert!(
        rx.try_recv().is_err(),
        "forgotten load published a document"
    );
}
