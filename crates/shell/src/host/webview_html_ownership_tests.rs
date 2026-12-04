//! Изоляция проектов, барьеров удаления и отказов диска.
use super::*;
use crate::host::webview_owner::ViewOwnerKey;

fn fixture(label: &str) -> Arc<HtmlCache> {
    Arc::new(HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        recent: Mutex::default(),
        root: std::env::temp_dir().join(format!("kamin-r6-{label}-{}", std::process::id())),
    })
}
fn key(extension: &str, project: &str) -> String {
    ViewOwnerKey(
        extension.into(),
        format!("/{extension}"),
        "form".into(),
        Some(project.into()),
    )
    .storage()
}
fn accept(cache: &HtmlCache, key: &str, html: &str) {
    let provider = ViewOwnerKey::parse(key).unwrap().1;
    let mut stamp = cache.begin(key, &provider, "generation").unwrap();
    stamp.revision = 1;
    assert!(cache.accept(key, &stamp, html, || {}));
}
fn pause(jobs: &Queue) -> mpsc::Sender<()> {
    let (tx, rx) = mpsc::channel();
    let (resume, paused) = mpsc::channel();
    jobs.send(Job::Pause(tx, paused)).unwrap();
    rx.recv_timeout(std::time::Duration::from_secs(3)).unwrap();
    resume
}

#[test]
fn host_audit_project_html_does_not_cross_cold_or_memory_cache() {
    let cache = fixture("project-html");
    let (a, b) = (key("owner", "A"), key("owner", "B"));
    accept(&cache, &a, "A/3");
    cache.save_latest(&a, "/owner", "A/3").unwrap();
    assert_eq!(cache.read_html(&b, "/owner").unwrap(), None);
    assert!(!cache.latest.lock().unwrap().contains_key(&b));
    accept(&cache, &b, "B/1");
    cache.save_latest(&b, "/owner", "B/1").unwrap();
    assert_eq!(
        cache.read_html(&a, "/owner").unwrap().as_deref(),
        Some("A/3")
    );
    assert_eq!(
        cache.read_html(&b, "/owner").unwrap().as_deref(),
        Some("B/1")
    );
}

#[test]
fn host_audit_failed_view_write_does_not_block_another_owner() {
    let cache = fixture("independent-writes");
    let (x, y) = (key("X", "A"), key("Y", "A"));
    accept(&cache, &x, "X/2");
    accept(&cache, &y, "Y/2");
    let blocked = cache.path(&x, "/X").parent().unwrap().to_owned();
    std::fs::create_dir_all(blocked.parent().unwrap()).unwrap();
    std::fs::write(&blocked, "failed directory").unwrap();
    let jobs = start_worker(cache.clone());
    let resume = pause(&jobs);
    jobs.send(Job::Save(x.clone())).unwrap();
    jobs.send(Job::Save(y.clone())).unwrap();
    let (tx, rx) = mpsc::channel();
    let (finish, paused) = mpsc::channel();
    jobs.send(Job::Pause(tx, paused)).unwrap();
    resume.send(()).unwrap();
    rx.recv_timeout(std::time::Duration::from_secs(3)).unwrap();
    let y_saved = cache.path(&y, "/Y").is_file();
    std::fs::remove_file(blocked).unwrap();
    finish.send(()).unwrap();
    jobs.shutdown();
    assert!(
        y_saved,
        "X disk failure prevented independent Y from being saved"
    );
    assert_eq!(cache.read_html(&x, "/X").unwrap().as_deref(), Some("X/2"));
}

#[test]
fn host_audit_uninstall_same_id_does_not_cancel_another_owner_save() {
    let cache = fixture("owner-barrier");
    let x = key("X", "A");
    accept(&cache, &x, "X/2");
    let jobs = start_worker(cache.clone());
    let resume = pause(&jobs);
    jobs.send(Job::Save(x.clone())).unwrap();
    jobs.send(Job::ForgetOwner(
        ViewOwnerKey::parse(&key("Y", "A")).unwrap(),
    ))
    .unwrap();
    resume.send(()).unwrap();
    jobs.shutdown();
    assert_eq!(cache.read_html(&x, "/X").unwrap().as_deref(), Some("X/2"));
}

#[test]
fn host_audit_readable_legacy_survives_failed_migration_and_is_project_owned() {
    let cache = fixture("readonly-migration");
    let data = cache.root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(
        data.join("webview-html-legacy-owner.json"),
        r#"{"project":"A"}"#,
    )
    .unwrap();
    claim_legacy(&data, &cache.root);
    claim::capture_views(
        &data,
        &cache.root,
        [("form".into(), ("owner".into(), "/owner".into()))].into(),
    );
    let legacy = cache.root.join("webview-html/form.html");
    std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
    std::fs::write(&legacy, "saved in main").unwrap();
    std::fs::write(cache.root.join("webview-html-v2"), "broken scan").unwrap();
    std::fs::write(cache.root.join("webview-html-v4"), "readonly destination").unwrap();
    assert_eq!(cache.read_html(&key("owner", "B"), "/owner").unwrap(), None);
    assert_eq!(
        cache
            .read_html(&key("owner", "A"), "/owner")
            .unwrap()
            .as_deref(),
        Some("saved in main")
    );
    assert!(
        legacy.is_file(),
        "failed migration removed the only readable document"
    );
}

#[test]
fn host_audit_legacy_delete_uses_captured_extension_owner() {
    let cache = fixture("legacy-owner-delete");
    let data = cache.root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(
        data.join("webview-html-legacy-owner.json"),
        r#"{"project":"A"}"#,
    )
    .unwrap();
    claim_legacy(&data, &cache.root);
    claim::capture_views(
        &data,
        &cache.root,
        [("form".into(), ("X".into(), "/X".into()))].into(),
    );
    let legacy = cache.root.join("webview-html/form.html");
    std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
    std::fs::write(&legacy, "X/1").unwrap();
    cache
        .delete_owner(&ViewOwnerKey::parse(&key("Y", "A")).unwrap())
        .unwrap();
    assert!(
        legacy.is_file(),
        "uninstall Y deleted X's raw main snapshot"
    );
    cache
        .delete_owner(&ViewOwnerKey::parse(&key("X", "B")).unwrap())
        .unwrap();
    assert!(
        !legacy.exists(),
        "owner uninstall must clear its legacy snapshot even in another project"
    );
}

#[test]
fn host_audit_r7_a2_last_workspace_cannot_claim_unowned_html() {
    let cache = fixture("unknown-project");
    let data = cache.root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("workspace.json"), r#"{"path":"B"}"#).unwrap();
    let legacy = cache.root.join("webview-html/form.html");
    std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
    std::fs::write(&legacy, "A-private").unwrap();
    claim_legacy(&data, &cache.root);
    claim::capture_views(
        &data,
        &cache.root,
        [("form".into(), ("owner".into(), "/owner".into()))].into(),
    );
    assert_eq!(cache.read_html(&key("owner", "B"), "/owner").unwrap(), None);
    assert_eq!(std::fs::read_to_string(&legacy).unwrap(), "A-private");
    assert!(!data.join("webview-html-legacy-owner.json").exists());
    assert!(!cache.path(&key("owner", "B"), "/owner").exists());
}

#[test]
fn host_audit_r7_b4_corrupt_current_snapshot_does_not_hide_readable_source() {
    let cache = fixture("corrupt-current");
    let data = cache.root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(
        data.join("webview-html-legacy-owner.json"),
        r#"{"project":"A"}"#,
    )
    .unwrap();
    claim_legacy(&data, &cache.root);
    claim::capture_views(
        &data,
        &cache.root,
        [("form".into(), ("owner".into(), "/owner".into()))].into(),
    );
    let legacy = cache.root.join("webview-html/form.html");
    std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
    std::fs::write(&legacy, "readable legacy").unwrap();
    for id in [key("owner", "A"), "form".into()] {
        let path = cache.path(&id, "/owner");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "{broken").unwrap();
    }
    assert_eq!(
        cache
            .read_html(&key("owner", "A"), "/owner")
            .unwrap()
            .as_deref(),
        Some("readable legacy")
    );
}
