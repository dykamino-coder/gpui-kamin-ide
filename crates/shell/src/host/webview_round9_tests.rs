//! Подтверждённая очистка формы переживает выход.
use super::*;
use crate::host::{webview_owner as ownership, webview_state as state};

#[test]
fn host_audit_r9_b2_clean_worker_shutdown_persists_accepted_clear() {
    let _serial = crate::host::view_resolution::serial_test();
    let root = crate::test_temp::dir("kamin-r9-state");
    let pages = Arc::new(Pages::new(root));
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
    state::storage::archive(&pages.root, &key).unwrap();
    assert!(state::receive(
        &serde_json::json!({"__view":key,"document":document,"sequence":2})
    ));
    let jobs = start_worker(pages.clone());
    jobs.shutdown();
    state::forget(&key);
    state::bind_project(&key, "/r9.owner", serde_json::json!("r9-A"));
    state::storage::restore(&pages.root, &key);
    assert!(
        !state::bootstrap(&key).contains("T1"),
        "acknowledged clear resurrected archived T1"
    );
}
