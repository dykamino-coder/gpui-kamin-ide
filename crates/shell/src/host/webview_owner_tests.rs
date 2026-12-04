//! Сценарии владения через штатные workspace, inventory и WS handlers.
use super::{
    events::{ShellEvent, TermEvent},
    webview_html as html, webview_state as state,
};
use serde_json::json;
use smol::channel::Sender;
use std::time::{Duration, Instant};

fn document(id: &str) -> u64 {
    state::bootstrap(id)
        .split("window.__kaminDocument=")
        .nth(1)
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .parse()
        .unwrap()
}
fn workspace(tx: &Sender<ShellEvent>, root: &str) {
    super::ws_events::dispatch(tx, "kamin:workspace:changed", &json!(root));
}
fn identity(tx: &Sender<ShellEvent>, id: &str, provider: &str, root: &str) {
    assert!(html::handle(
        tx,
        "kamin:webviewView:identity",
        &json!({
            "id":id,"extensionId":"r6.owner","provider":provider,"project":root,"generation":root
        })
    ));
}
fn snapshot(id: &str, value: &str) {
    assert!(state::receive(
        &json!({"__view":id,"document":document(id),"sequence":1,"state":value})
    ));
}

#[test]
fn host_audit_r6_a2_project_switch_never_publishes_other_projects_html() {
    let _serial = super::view_resolution::serial_test();
    let (tx, rx) = smol::channel::unbounded();
    let id = "r6-html";
    super::connect::register_dynamic_webview(id);
    workspace(&tx, "html-A");
    identity(&tx, id, "/r6-html", "html-A");
    html::handle(
        &tx,
        "kamin:webviewView:html",
        &json!({"id":id,"extensionId":"r6.owner",
        "provider":"/r6-html","project":"html-A","generation":"html-A","revision":3,"html":"<p>only A/3</p>"}),
    );
    let deadline = Instant::now() + Duration::from_millis(300);
    while Instant::now() < deadline {
        while rx.try_recv().is_ok() {}
        std::thread::sleep(Duration::from_millis(5));
    }
    workspace(&tx, "html-B");
    identity(&tx, id, "/r6-html", "html-B");
    let deadline = Instant::now() + Duration::from_millis(300);
    while Instant::now() < deadline {
        while let Ok(event) = rx.try_recv() {
            if let ShellEvent::Term(TermEvent::WebviewHtml(_, page)) = event {
                assert!(
                    !page.ends_with("<p>only A/3</p>"),
                    "B received HTML belonging to A"
                );
            }
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn host_audit_r6_a3_workspace_round_trip_preserves_state_after_child_reset() {
    let _serial = super::view_resolution::serial_test();
    let (tx, _rx) = smol::channel::unbounded();
    let id = "r6-state";
    super::connect::register_dynamic_webview(id);
    workspace(&tx, "state-A");
    identity(&tx, id, "/r6-state", "state-A");
    state::begin_document(id);
    snapshot(id, "only A");
    workspace(&tx, "state-B");
    identity(&tx, id, "/r6-state", "state-B");
    state::begin_document(id);
    snapshot(id, "only B");
    crate::host_link::view_resolution().lock().unwrap().reset();
    workspace(&tx, "state-A");
    identity(&tx, id, "/r6-state", "state-A");
    assert_eq!(
        state::for_provider(id)["state"],
        "only A",
        "return to A lost its saved form"
    );
    assert!(state::bootstrap(id).contains("only A"));
    workspace(&tx, "state-B");
    identity(&tx, id, "/r6-state", "state-B");
    assert_eq!(state::for_provider(id)["state"], "only B");
}

#[test]
fn host_audit_r6_a4_cold_inventory_document_survives_provider_identity() {
    let _serial = super::view_resolution::serial_test();
    let (tx, _rx) = smol::channel::unbounded();
    let id = "r6-cold";
    super::connect::register_dynamic_webview(id);
    let root = std::env::temp_dir().join(format!("kamin-r6-cold-{}", std::process::id()));
    let provider = root.join("builtin-extensions").join("owner");
    std::fs::create_dir_all(&provider).unwrap();
    std::fs::write(
        provider.join("package.json"),
        json!({"publisher":"r6","name":"owner",
        "contributes":{"views":{"sidebar":[{"id":id,"type":"webview"}]}}})
        .to_string(),
    )
    .unwrap();
    workspace(&tx, "cold-A");
    super::webview_inventory::start(
        &kamin_sidecar::HostMode::DevRepo {
            repo_root: root.clone(),
        },
        &root,
        &root,
        tx.clone(),
    );
    let deadline = Instant::now() + Duration::from_secs(2);
    let provider = provider.to_string_lossy();
    while state::for_provider(id)["provider"] != provider.as_ref() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(state::for_provider(id)["provider"], provider.as_ref());
    state::begin_document(id);
    let shown = document(id);
    identity(&tx, id, &provider, "cold-A");
    assert_eq!(
        document(id),
        shown,
        "late identity invalidated the mounted cold page"
    );
    snapshot(id, "after identity");
    assert_eq!(state::for_provider(id)["state"], "after identity");
}
