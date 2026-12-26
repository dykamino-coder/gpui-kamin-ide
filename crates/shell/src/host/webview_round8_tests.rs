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
            "project":project,"generation":project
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
                "project":project,"generation":project,"revision":1,"html":format!("page-{index}")
            }),
        );
    }
    let (paused, wait) = mpsc::channel();
    let (resume, blocked) = mpsc::channel();
    owner().1.send(Job::Pause(paused, blocked)).unwrap();
    wait.recv_timeout(std::time::Duration::from_secs(60))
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
fn host_audit_r8_b1_late_inventory_cannot_revoke_runtime_registration() {
    let _serial = crate::host::view_resolution::serial_test();
    let (tx, rx) = smol::channel::unbounded();
    ownership::workspace(Some("r8-inventory".into()), &tx);
    let id = "r8-runtime";
    register(&tx, id, "r8-inventory");
    let expected = ownership::key(id);
    ownership::inventory(Default::default());
    handle(
        &tx,
        "kamin:webviewView:html",
        &serde_json::json!({
            "id":id,"extensionId":"r8.owner","provider":"/r8.owner",
            "project":"r8-inventory","generation":"r8-inventory","revision":3,"html":"new-Y"
        }),
    );
    assert_eq!(ownership::key(id), expected);
    assert!(std::iter::from_fn(|| rx.try_recv().ok()).any(|event| matches!(event,
        ShellEvent::Term(TermEvent::WebviewHtml(key, page)) if key == expected && page.ends_with("new-Y"))));
}
