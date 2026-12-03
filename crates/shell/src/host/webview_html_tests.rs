//! Дисковая часть того же инварианта, что проверяется скрытыми панелями.
use super::*;

pub(crate) fn verify_cache_revisions() {
    let root = std::env::temp_dir().join(format!("kamin-host-audit-{}", std::process::id()));
    let cache = HtmlCache {
        current: Mutex::default(),
        root,
    };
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
    let saved: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(
        saved["html"], "latest",
        "write failure destroyed last readable HTML"
    );
    let other = cache.begin(id, "extension/b", "next").unwrap();
    cache.load(id, &other, &tx).unwrap();
    assert!(
        rx.try_recv().is_err(),
        "another provider reused the snapshot"
    );
    assert_ne!(cache.path("a/b", "c"), cache.path("a", "b/c"));
}
