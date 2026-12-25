//! Регрессии регистрации владельца и UI при переходе между проектами.

use super::{webview_html as html, webview_owner as owner};
use crate::events::{ShellEvent, TermEvent};
use gpui::{AppContext as _, Context, Entity, IntoElement, Render, TestAppContext};
use serde_json::json;

fn register(tx: &smol::channel::Sender<ShellEvent>, id: &str, extension: &str, project: &str) {
    super::connect::register_dynamic_webview(id);
    assert!(html::handle(
        tx,
        "kamin:webviewView:identity",
        &json!({
            "id":id,"extensionId":extension,"provider":format!("/{extension}"),
            "project":project,"generation":project
        })
    ));
}

fn publish(tx: &smol::channel::Sender<ShellEvent>, id: &str, extension: &str, project: &str) {
    html::handle(
        tx,
        "kamin:webviewView:html",
        &json!({
            "id":id,"extensionId":extension,"provider":format!("/{extension}"),
            "project":project,"generation":project,"revision":1,"html":extension
        }),
    );
}

#[test]
fn host_audit_r7_a1_prefixed_sidebar_uses_registered_owner() {
    let _serial = super::view_resolution::serial_test();
    let (tx, rx) = smol::channel::unbounded();
    owner::workspace(Some("r7-prefix".into()), &tx);
    for id in ["webview-r7-tools", "r7-tools"] {
        register(&tx, id, "r7.prefix", "r7-prefix");
        let key = owner::key(id);
        assert_eq!(owner::ViewOwnerKey::parse(&key).unwrap().2, id);
        publish(&tx, id, "r7.prefix", "r7-prefix");
        assert!(
            std::iter::from_fn(|| rx.try_recv().ok()).any(|event| matches!(event,
            ShellEvent::Term(TermEvent::WebviewHtml(ref published, ref page))
                if published == &key && page.ends_with("r7.prefix")))
        );
    }
    assert_eq!(
        owner::key("webview-unregistered-editor"),
        "webview-unregistered-editor"
    );
}

#[test]
fn host_audit_r7_b1_replacement_owner_registers_without_restart() {
    let _serial = super::view_resolution::serial_test();
    let (tx, rx) = smol::channel::unbounded();
    owner::workspace(Some("r7-replace".into()), &tx);
    let id = "r7-replace-view";
    register(&tx, id, "r7.X", "r7-replace");
    publish(&tx, id, "r7.X", "r7-replace");
    html::handle(
        &tx,
        "kamin:webviewView:forget",
        &json!({
            "id":id,"extensionId":"r7.X","provider":"/r7.X"
        }),
    );
    register(&tx, id, "r7.Y", "r7-replace");
    let key = owner::key(id);
    assert_eq!(owner::ViewOwnerKey::parse(&key).unwrap().0, "r7.Y");
    publish(&tx, id, "r7.Y", "r7-replace");
    assert!(
        std::iter::from_fn(|| rx.try_recv().ok()).any(|event| matches!(event,
        ShellEvent::Term(TermEvent::WebviewHtml(ref published, ref page))
            if published == &key && page.ends_with("r7.Y")))
    );
    publish(&tx, id, "r7.X", "r7-replace");
    assert_eq!(
        owner::key(id),
        key,
        "late HTML must not reclaim a replaced owner"
    );
}

struct Fixture(Entity<crate::root::RootView>);
impl Render for Fixture {
    fn render(&mut self, _: &mut gpui::Window, _: &mut Context<Self>) -> impl IntoElement {
        gpui::div()
    }
}

fn until(mut ready: impl FnMut() -> bool) {
    let end = std::time::Instant::now() + std::time::Duration::from_secs(3);
    while !ready() {
        assert!(
            std::time::Instant::now() < end,
            "inventory did not complete"
        );
        std::thread::sleep(std::time::Duration::from_millis(1));
    }
}

#[test]
fn host_audit_r7_b2_failed_inventory_does_not_freeze_legacy_owners() {
    let _serial = super::view_resolution::serial_test();
    let root = crate::test_temp::dir("kamin-r7-inventory");
    let data = root.join("data");
    let builtin = root.join("builtin-extensions");
    std::fs::create_dir_all(&data).unwrap();
    for extension in ["X", "Y"] {
        std::fs::create_dir_all(builtin.join(extension)).unwrap();
    }
    let manifest = |id: &str| {
        json!({"publisher":"r7","name":id,
        "contributes":{"views":{"tools":[{"id":format!("r7-{id}"),"type":"webview"}]}}})
        .to_string()
    };
    std::fs::write(builtin.join("X/package.json"), "{").unwrap();
    std::fs::write(builtin.join("Y/package.json"), manifest("Y")).unwrap();
    let (tx, _) = smol::channel::unbounded();
    owner::workspace(Some("r7-inventory".into()), &tx);
    let mode = kamin_sidecar::HostMode::DevRepo {
        repo_root: root.clone(),
    };
    super::webview_inventory::start(&mode, &data, &root, tx.clone());
    until(|| {
        super::webview_state::for_provider("r7-Y")["provider"]
            == builtin.join("Y").to_string_lossy().as_ref()
    });
    let captured = data.join("webview-html-legacy-views.json");
    assert!(
        !captured.exists(),
        "partial scan became a permanent ownership claim"
    );
    std::fs::write(data.join("global-state.json"), "{").unwrap();
    super::webview_inventory::start(&mode, &data, &root, tx.clone());
    // An incomplete startup scan cannot revoke the live provider's ownership.
    until(|| owner::key("r7-Y") != "r7-Y");
    assert!(
        !captured.exists(),
        "unreadable extension state became a permanent claim"
    );
    std::fs::write(data.join("global-state.json"), "{}").unwrap();
    std::fs::write(builtin.join("X/package.json"), manifest("X")).unwrap();
    super::webview_inventory::start(&mode, &data, &root, tx.clone());
    until(|| {
        super::webview_state::for_provider("r7-X")["provider"]
            == builtin.join("X").to_string_lossy().as_ref()
    });
    let saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(captured).unwrap()).unwrap();
    assert_eq!(saved["r7-X"][0], "r7.X");
    assert_eq!(saved["r7-Y"][0], "r7.Y");
    owner::inventory(Default::default(), &tx);
}

#[gpui::test]
fn host_audit_r7_a4_project_round_trip_resets_ui_by_old_owner(cx: &mut TestAppContext) {
    let _serial = super::view_resolution::serial_test();
    let (tx, rx) = smol::channel::unbounded();
    let id = "r7-ui-view";
    owner::workspace(Some("r7-ui-A".into()), &tx);
    register(&tx, id, "r7.ui", "r7-ui-A");
    let a = owner::key(id);
    let (fixture, visual) = cx.add_window_view(|_, cx| {
        Fixture(cx.new(|cx| crate::root::RootView::initial_state(tx.clone(), cx)))
    });
    visual.update(|_, cx| {
        let root = fixture.read(cx).0.clone();
        root.update(cx, |root, cx| {
            let view = crate::activity::DynView {
                id: id.into(),
                name: "Tools".into(),
                webview: true,
            };
            // Both successful readiness and exhausted retry state belong to A.
            root.apply(ShellEvent::Term(TermEvent::WebviewAlive(a.clone())), cx);
            root.apply(
                ShellEvent::Term(TermEvent::ForceViewLoadError(id.into())),
                cx,
            );
            root.webview_cover.insert(a.clone(), Default::default());
            assert_eq!(root.view_resolve_tries.get(&a), Some(&45));
            owner::workspace(Some("r7-ui-B".into()), &tx);
            let b = owner::key(id);
            while let Ok(event) = rx.try_recv() {
                root.apply(event, cx);
            }
            assert!(!root.webviews_alive.contains(&a));
            assert!(!root.webview_cover.contains_key(&a));
            assert!(!root.view_resolve_tries.contains_key(&a));
            let _ = root.contributed_webview_section(&view, &kamin_theme::DARK, false, cx);
            assert_eq!(root.view_resolve_tries.get(&b), Some(&1));
            root.apply(ShellEvent::Term(TermEvent::WebviewAlive(a.clone())), cx);
            root.apply(ShellEvent::Term(TermEvent::WebviewForgotten(a.clone())), cx);
            assert_eq!(root.view_resolve_tries.get(&b), Some(&1));
            owner::workspace(Some("r7-ui-A".into()), &tx);
            while let Ok(event) = rx.try_recv() {
                root.apply(event, cx);
            }
            let _ = root.contributed_webview_section(&view, &kamin_theme::DARK, false, cx);
            assert_eq!(root.view_resolve_tries.get(&a), Some(&1));
            assert!(!root.view_resolve_tries.contains_key(&b));
        });
    });
}

#[gpui::test]
fn retry_after_a_successful_resolve_without_html_requests_a_new_document(cx: &mut TestAppContext) {
    let _serial = super::view_resolution::serial_test();
    let (tx, _rx) = smol::channel::unbounded();
    let id = "panel-retry-view";
    owner::workspace(Some("panel-retry".into()), &tx);
    register(&tx, id, "retry.ui", "panel-retry");
    let owner = owner::key(id);
    let (fixture, visual) = cx.add_window_view(|_, cx| {
        Fixture(cx.new(|cx| crate::root::RootView::initial_state(tx.clone(), cx)))
    });
    visual.update(|_, cx| {
        let root = fixture.read(cx).0.clone();
        root.update(cx, |root, cx| {
            super::view_resolution::PreparedRequest::new(id).run(|| Ok(()));
            let requested = || {
                crate::host_link::view_resolution()
                    .lock()
                    .unwrap()
                    .is_requested(&owner)
            };
            assert!(requested());
            root.apply(
                ShellEvent::Term(TermEvent::ForceViewLoadError(id.into())),
                cx,
            );
            root.webview_cover.entry(owner.clone()).or_default();
            root.webviews_alive.insert(owner.clone());
            root.apply(ShellEvent::Term(TermEvent::RetryView(id.into())), cx);
            assert!(!requested());
            assert!(!root.webview_cover.contains_key(&owner));
            assert!(!root.webviews_alive.contains(&owner));
            assert!(!root.view_resolve_tries.contains_key(&owner));
            let mut resolved = false;
            super::view_resolution::PreparedRequest::new(id).run(|| {
                resolved = true;
                Ok(())
            });
            assert!(resolved);
        });
    });
    owner::workspace(None, &tx);
}
