//! Узкий круг: дисковая страница становится resident, подтверждённая очистка переживает выход.
use super::*;
use crate::host::{webview_owner as ownership, webview_state as state};

#[test]
fn host_audit_r9_a2_disk_page_returns_without_waiting_for_worker() {
    let _serial = crate::host::view_resolution::serial_test();
    let (tx, rx) = smol::channel::unbounded();
    let id = "r9-cold-page";
    ownership::workspace(Some("r9-A".into()), &tx);
    crate::host::connect::register_dynamic_webview(id);
    handle(
        &tx,
        "kamin:webviewView:identity",
        &serde_json::json!({
            "id":id,"extensionId":"r9.owner","provider":"/r9.owner",
            "project":"r9-A","generation":"r9-A","installation":"r9-fixture"
        }),
    );
    let key = ownership::key(id);
    let cache = &owner().0;
    let stamp = cache.current.lock().unwrap().get(&key).unwrap().clone();
    let path = cache.path(&key, &stamp.provider);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, r#"{"html":"cold-A/T2","installation":"r9-fixture"}"#).unwrap();
    cache.load(&key, &stamp, &tx).unwrap();
    assert!(std::iter::from_fn(|| rx.try_recv().ok()).any(|event| matches!(event,
        ShellEvent::Term(TermEvent::WebviewHtml(k, html)) if k == key && html.ends_with("cold-A/T2"))));
    let (paused, wait) = mpsc::channel();
    let (resume, blocked) = mpsc::channel();
    owner().1.send(Job::Pause(paused, blocked)).unwrap();
    wait.recv_timeout(std::time::Duration::from_secs(3))
        .unwrap();
    ownership::workspace(Some("r9-B".into()), &tx);
    while rx.try_recv().is_ok() {}
    ownership::workspace(Some("r9-A".into()), &tx);
    let immediate = std::iter::from_fn(|| rx.try_recv().ok()).any(|event| matches!(event,
        ShellEvent::Term(TermEvent::WebviewHtml(k, html)) if k == key && html.ends_with("cold-A/T2")));
    resume.send(()).unwrap();
    assert!(
        immediate,
        "previously displayed disk HTML waited for worker"
    );
}

#[test]
fn host_audit_r9_b2_clean_worker_shutdown_persists_accepted_clear() {
    let _serial = crate::host::view_resolution::serial_test();
    let root = std::env::temp_dir().join(format!("kamin-r9-state-{}", std::process::id()));
    let cache = Arc::new(HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        recent: Mutex::default(),
        root,
    });
    let key = ownership::ViewOwnerKey(
        "r9.owner".into(),
        "/r9.owner".into(),
        "r9-clear".into(),
        Some("r9-A".into()),
    )
    .storage();
    state::bind_project(&key, "/r9.owner", serde_json::json!("r9-A"));
    let document = state::for_provider(&key); // Cold provider path, before accepting input.
    assert_eq!(document["hasState"], false);
    let script = state::bootstrap(&key);
    let document: u64 = script
        .split("window.__kaminDocument=")
        .nth(1)
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .parse()
        .unwrap();
    assert!(state::receive(
        &serde_json::json!({"__view":key,"document":document,
        "sequence":1,"state":{"draft":"T1"}})
    ));
    state::storage::archive(&cache.root, &key).unwrap();
    assert!(state::receive(
        &serde_json::json!({"__view":key,"document":document,"sequence":2})
    ));
    let jobs = start_worker(cache.clone());
    jobs.shutdown();
    state::forget(&key);
    state::bind_project(&key, "/r9.owner", serde_json::json!("r9-A"));
    state::storage::restore(&cache.root, &key);
    assert!(
        !state::bootstrap(&key).contains("T1"),
        "acknowledged clear resurrected archived T1"
    );
}
