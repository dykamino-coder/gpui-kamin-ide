//! Проверки регрессий круга 8 через события хоста и настоящий дисковый worker.
use super::*;
use crate::host::webview_owner::{self as ownership, ViewOwnerKey};

fn register(tx: &Sender<ShellEvent>, id: &str, project: &str) {
    crate::host::connect::register_dynamic_webview(id);
    handle(
        tx,
        "kamin:webviewView:identity",
        &serde_json::json!({
            "id":id,"extensionId":"r8.owner","provider":"/r8.owner",
            "project":project,"generation":project,"installation":"r8-fixture"
        }),
    );
}

#[test]
fn host_audit_r8_b4_historical_pages_are_bounded_and_evicted_forms_restore() {
    let _serial = crate::host::view_resolution::serial_test();
    let (tx, _rx) = smol::channel::unbounded();
    let id = "r8-budget";
    let mut first = String::new();
    for index in 0..20 {
        let project = format!("r8-budget-{index}");
        ownership::workspace(Some(project.clone()), &tx);
        register(&tx, id, &project);
        let key = ownership::key(id);
        if index == 0 {
            first = key.clone();
        }
        let script = crate::host::webview_state::bootstrap(&key);
        let document: u64 = script
            .split("window.__kaminDocument=")
            .nth(1)
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        assert!(crate::host::webview_state::receive(&serde_json::json!({
            "__view":key,"document":document,"sequence":1,"state":{"draft":index}
        })));
        handle(
            &tx,
            "kamin:webviewView:html",
            &serde_json::json!({
                "id":id,"extensionId":"r8.owner","provider":"/r8.owner",
                "project":project,"generation":project,"installation":"r8-fixture","revision":1,"html":format!("page-{index}")
            }),
        );
    }
    let (paused, wait) = mpsc::channel();
    let (resume, blocked) = mpsc::channel();
    owner().1.send(Job::Pause(paused, blocked)).unwrap();
    wait.recv_timeout(std::time::Duration::from_secs(5))
        .unwrap();
    let retained = owner()
        .0
        .current
        .lock()
        .unwrap()
        .keys()
        .filter(|key| ViewOwnerKey::parse(key).is_some_and(|key| key.2 == id))
        .count();
    resume.send(()).unwrap();
    assert!(
        retained <= 8,
        "retained {retained} historical project pages"
    );
    ownership::workspace(Some("r8-budget-0".into()), &tx);
    assert_eq!(
        crate::host::webview_state::for_provider(&first)["state"],
        serde_json::json!({"draft":0})
    );
}

#[test]
fn host_audit_r8_a2_resident_return_bypasses_blocked_disk_worker() {
    let _serial = crate::host::view_resolution::serial_test();
    let (tx, rx) = smol::channel::unbounded();
    ownership::workspace(Some("r8-A".into()), &tx);
    let id = "r8-resident";
    register(&tx, id, "r8-A");
    handle(
        &tx,
        "kamin:webviewView:html",
        &serde_json::json!({
            "id":id,"extensionId":"r8.owner","provider":"/r8.owner",
            "project":"r8-A","generation":"r8-A","installation":"r8-fixture","revision":2,"html":"A/T2"
        }),
    );
    let a = ownership::key(id);
    let (paused, wait) = mpsc::channel();
    let (resume, blocked) = mpsc::channel();
    owner().1.send(Job::Pause(paused, blocked)).unwrap();
    wait.recv_timeout(std::time::Duration::from_secs(3))
        .unwrap();
    ownership::workspace(Some("r8-B".into()), &tx);
    while rx.try_recv().is_ok() {}
    ownership::workspace(Some("r8-A".into()), &tx);
    let immediate = std::iter::from_fn(|| rx.try_recv().ok()).any(|event| {
        matches!(event,
        ShellEvent::Term(TermEvent::WebviewHtml(key, page)) if key == a && page.ends_with("A/T2"))
    });
    resume.send(()).unwrap();
    assert!(
        immediate,
        "resident A HTML waited behind unrelated disk work"
    );
}

#[test]
fn host_audit_r8_b1_late_inventory_cannot_revoke_runtime_registration() {
    let _serial = crate::host::view_resolution::serial_test();
    let (tx, rx) = smol::channel::unbounded();
    ownership::workspace(Some("r8-inventory".into()), &tx);
    let id = "r8-runtime";
    register(&tx, id, "r8-inventory");
    let expected = ownership::key(id);
    ownership::inventory(Default::default(), &tx);
    handle(
        &tx,
        "kamin:webviewView:html",
        &serde_json::json!({
            "id":id,"extensionId":"r8.owner","provider":"/r8.owner",
            "project":"r8-inventory","generation":"r8-inventory","installation":"r8-fixture","revision":3,"html":"new-Y"
        }),
    );
    assert_eq!(ownership::key(id), expected);
    assert!(std::iter::from_fn(|| rx.try_recv().ok()).any(|event| matches!(event,
        ShellEvent::Term(TermEvent::WebviewHtml(key, page)) if key == expected && page.ends_with("new-Y"))));
}

#[test]
fn host_audit_r8_b3_baked_theme_is_not_migrated_or_removed() {
    let root = std::env::temp_dir().join(format!("kamin-r8-theme-{}", std::process::id()));
    let cache = HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        recent: Mutex::default(),
        root,
    };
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
    let raw = cache.root.join("webview-html/form.html");
    std::fs::create_dir_all(raw.parent().unwrap()).unwrap();
    let baked = "<style id=\"__kaminThemeVars\">old theme</style><p>old</p>";
    std::fs::write(&raw, baked).unwrap();
    let key = ViewOwnerKey(
        "owner".into(),
        "/owner".into(),
        "form".into(),
        Some("A".into()),
    )
    .storage();
    assert_eq!(cache.read_html(&key, "/owner").unwrap(), None);
    assert_eq!(std::fs::read_to_string(raw).unwrap(), baked);
    assert!(!cache.path(&key, "/owner").exists());
}
