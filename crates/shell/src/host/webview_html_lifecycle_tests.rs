//! Совместимость owner-qualified кэша и упорядоченное удаление снимков.
use super::*;

fn cache(label: &str) -> Arc<HtmlCache> {
    Arc::new(HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        root: std::env::temp_dir().join(format!("kamin-{label}-{}", std::process::id())),
    })
}

#[test]
fn host_audit_cache_survives_application_version_changes() {
    let cache = cache("migration");
    let (id, provider) = ("upgrade/view", "installed/owner");
    let key: String = format!("0.0.older\0{provider}\0{id}")
        .bytes()
        .map(|b| format!("{b:02x}"))
        .collect();
    let path = key
        .as_bytes()
        .chunks(100)
        .fold(cache.root.join("webview-html-v2"), |p, s| {
            p.join(std::str::from_utf8(s).unwrap())
        })
        .join("snapshot.json");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(
        path,
        serde_json::json!({"html":"before upgrade"}).to_string(),
    )
    .unwrap();
    let cold = cache.cold(id, provider).unwrap();
    let (tx, rx) = smol::channel::unbounded();
    cache.load(id, &cold, &tx).unwrap();
    assert!(
        matches!(rx.try_recv(), Ok(ShellEvent::Term(TermEvent::WebviewHtml(_, html))) if html.ends_with("before upgrade")),
        "upgrade lost owner-qualified HTML"
    );
    assert!(
        cache
            .path(id, provider)
            .starts_with(cache.root.join("webview-html-v3")),
        "application version still participates in the cache key"
    );
}

#[test]
fn host_audit_forget_orders_disk_deletion_before_reinstall_load() {
    let cache = cache("forget-disk");
    let (id, provider) = ("reinstall/view", "installed/owner");
    let mut stamp = cache.begin(id, provider, "old").unwrap();
    stamp.revision = 1;
    cache.accept(id, &stamp, "uninstalled document", || {});
    cache.save(id, &stamp, "uninstalled document").unwrap();
    let jobs = start_worker(cache.clone());
    let (entered, waiting) = mpsc::channel();
    let (resume, paused) = mpsc::channel();
    jobs.send(Job::Pause(entered, paused)).unwrap();
    waiting.recv().unwrap();
    jobs.send(Job::Save(id.into())).unwrap();
    assert!(cache.forget(id, provider, || jobs.forget(id, provider)));
    let cold = cache.cold(id, provider).unwrap();
    let (tx, rx) = smol::channel::unbounded();
    jobs.send(Job::Load(id.into(), cold, tx)).unwrap();
    let (done, completed) = mpsc::channel();
    let (finish, blocked) = mpsc::channel();
    jobs.send(Job::Pause(done, blocked)).unwrap();
    resume.send(()).unwrap();
    completed
        .recv_timeout(std::time::Duration::from_secs(2))
        .unwrap();
    finish.send(()).unwrap();
    assert!(
        rx.try_recv().is_err(),
        "reinstall resurrected uninstalled HTML"
    );
    assert!(
        !cache.path(id, provider).exists(),
        "forget left a disk snapshot"
    );
}
