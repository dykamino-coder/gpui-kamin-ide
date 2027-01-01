//! The production JS sender crosses the native snapshot receiver into a new bootstrap.
use super::*;
use crate::host::{view_resolution, webview_editor, webview_page, webview_state};
use serde_json::{Value, json};
use std::io::Write;
use std::process::{Command, Stdio};

fn renderer(input: Value) -> Value {
    let mut child = Command::new("node")
        .arg("-e")
        .arg(include_str!("handoff_fixture.js"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("node is required for the production shim integration test");
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.to_string().as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn session_query_keeps_the_document_writable_with_an_outstanding_post() {
    let responses = renderer(json!({
        "id":"session-query", "checkpoint":true,
        "bootstrap":"window.__kaminDocument=17",
        "transport":include_str!("../host/webview_transport.js")
    }));
    assert_eq!(responses[0]["checkpoint"], 19);
    assert_eq!(responses[0]["state"]["text"], "before");
    assert_eq!(responses[1]["token"], 20);
    assert_eq!(responses[1]["state"]["text"], "after cancellation");
    assert!(
        responses[1]["sequence"].as_u64().unwrap() > responses[0]["sequence"].as_u64().unwrap()
    );
}

#[test]
fn host_audit_handoff_last_pending_value_and_clear_reach_next_document() {
    let _serial = view_resolution::serial_test();
    let _cef = super::super::input::test_dispatch::capture();
    for clear in [false, true] {
        let id = format!("handoff-native-{clear}");
        let owner = json!(["editor", "audit.handoff", "test", id, false]).to_string();
        assert!(webview_page::register_editor(&id, &owner));
        webview_state::bind(&id, "audit.provider");
        webview_state::begin_document(&id);
        let document = webview_state::document(&id).unwrap();
        crate::host::webview_documents::stage_html(&id, "<p>old</p>".into());
        let revision = crate::host::webview_documents::html_rev(&id).unwrap();
        let (incarnation, _browser) = super::super::browsers::ready_fixture(&id, &owner, revision);
        crate::host::webview_documents::stage_html(&id, "<p>new</p>".into());
        super::super::lifecycle::ensure_html_view(&id);
        let token = PENDING
            .lock()
            .unwrap()
            .get(&id)
            .expect("HTML replacement must snapshot the old renderer")
            .token;
        assert_eq!(
            super::super::browsers::snapshot_address(&id).unwrap().2,
            document
        );
        let requests = renderer(json!({"id":id,"bootstrap":webview_state::bootstrap(&id),
            "transport":include_str!("../host/webview_transport.js"),
            "teardown":true,"clear":clear,"token":token}));
        let requests = requests.as_array().unwrap();
        let outstanding = &requests.iter().find(|r| r["url"] == "/__ipc").unwrap()["body"];
        let posts: Vec<_> = requests
            .iter()
            .filter(|r| r["url"] == "/__handoff")
            .collect();
        assert_eq!(posts.len(), 2, "only the sealed token may retry");
        assert_eq!(posts[0], posts[1], "retry preserves state and sequence");
        // The first POST never arrived.
        let handoff = &posts[1]["body"];
        assert!(take_completed(&id, &owner, incarnation + 1, handoff).is_none());
        let accepted = take_completed(&id, &owner, incarnation, handoff).unwrap();
        assert!((accepted.done)());
        assert!(!super::super::browsers::exists(&id));
        assert!(take_completed(&id, &owner, incarnation, handoff).is_none());
        assert!(
            !webview_state::receive_owned(&owner, outstanding),
            "old POST overwrote final snapshot"
        );
        let provider = webview_state::for_provider(&id);
        if clear {
            assert_eq!(provider["hasState"], false);
        } else {
            assert_eq!(provider["state"]["text"], "last character");
        }
        webview_state::begin_document(&id);
        assert!(
            !webview_state::receive_owned(&owner, handoff),
            "old document survived navigation"
        );
        let restored = renderer(json!({"id":id,"bootstrap":webview_state::bootstrap(&id),
            "transport":include_str!("../host/webview_transport.js")}));
        assert_eq!(restored["hasState"], !clear);
        if !clear {
            assert_eq!(restored["state"]["text"], "last character");
        }
        webview_editor::close(&id);
    }
}

#[test]
fn host_audit_stale_owner_disposal_does_not_seal_current_renderer() {
    let _serial = view_resolution::serial_test();
    let _cef = super::super::input::test_dispatch::capture();
    let id = "handoff-stale-dispose";
    let owner = json!(["editor", "audit.handoff", "B", id, false]).to_string();
    assert!(webview_page::register_editor(id, &owner));
    webview_state::begin_document(&owner);
    let (_, _browser) = super::super::browsers::ready_fixture(id, &owner, 1);
    super::super::browsers::dispose_owner(id, "previous-project-A");
    assert!(!pending(id), "stale disposal sealed the new document");
    assert!(super::super::browsers::snapshot_address(id).is_some());
    super::super::browsers::dispose_owner_now(id, &owner);
    webview_editor::close(id);
}

#[test]
fn host_audit_ttl_handoff_rechecks_visibility_before_closing_renderer() {
    let _serial = view_resolution::serial_test();
    let _cef = super::super::input::test_dispatch::capture();
    let id = "handoff-shown-during-ttl";
    let owner = json!(["editor", "audit.handoff", "B", id, false]).to_string();
    assert!(webview_page::register_editor(id, &owner));
    webview_state::begin_document(&owner);
    let (incarnation, _browser) = super::super::browsers::ready_fixture(id, &owner, 1);
    let document = webview_state::document(&owner).unwrap();
    let (visible, retained) = super::super::visibility::reap_sets();
    super::super::visibility::mark_visible(vec![], vec![]);
    let now = Instant::now();
    for at in [now, now + Duration::from_secs(21)] {
        super::super::lifecycle::reap_hidden_at(
            vec![id.into()],
            &Default::default(),
            &Default::default(),
            at,
        );
    }
    let token = PENDING.lock().unwrap().get(id).unwrap().token;
    super::super::visibility::mark_visible(vec![id.into()], vec![]);
    let message = json!({"__view":id,"__kaminState":true,"document":document,
        "sequence":1,"hasState":false,"token":token});
    let completed = take_completed(id, &owner, incarnation, &message).unwrap();
    finish(id, completed);
    assert!(
        super::super::browsers::exists(id),
        "visible renderer was evicted after snapshot ACK"
    );
    assert!(!pending(id));
    super::super::visibility::mark_visible(
        visible.into_iter().collect(),
        retained.into_iter().collect(),
    );
    super::super::browsers::dispose_owner_now(id, &owner);
    webview_editor::close(id);
}

#[test]
fn silent_hidden_panel_keeps_its_state_and_retries_only_after_reveal() {
    let _serial = view_resolution::serial_test();
    let _cef = super::super::input::test_dispatch::capture();
    let id = "silent-ttl-panel";
    let owner = json!(["editor", "audit.handoff", "silent", id, false]).to_string();
    assert!(webview_page::register_editor(id, &owner));
    webview_state::begin_document(&owner);
    let (_, _browser) = super::super::browsers::ready_fixture(id, &owner, 1);
    let now = Instant::now();
    let tick = |seconds, shown| {
        let mut visible = std::collections::HashSet::new();
        if shown {
            visible.insert(id.to_owned());
        }
        super::super::lifecycle::reap_hidden_at(
            vec![id.into()],
            &visible,
            &Default::default(),
            now + Duration::from_secs(seconds),
        );
    };
    tick(0, false);
    tick(21, false);
    PENDING.lock().unwrap().get_mut(id).unwrap().started = now - Duration::from_secs(3);
    watchdog();
    for at in [24, 27, 45, 240] {
        tick(at, false);
        assert!(!pending(id));
        assert!(super::super::browsers::exists(id));
    }
    tick(241, true);
    tick(242, false);
    tick(263, false);
    assert!(PENDING.lock().unwrap().remove(id).is_some());
    super::super::browsers::dispose_owner_now(id, &owner);
    webview_editor::close(id);
}

#[test]
fn webview_chat_resume_keeps_renderer_and_input_order_across_host_replacement() {
    use crate::host::webview_documents as pages;
    let _serial = view_resolution::serial_test();
    let _cef = super::super::input::test_dispatch::capture();
    let id = "claudeBridgeChat.resume-fixture";
    let html = "<html></html><!-- kamin-chat:restored -->";
    webview_state::bind(id, "fixture");
    webview_state::begin_document(id);
    let epoch = webview_state::document(id).unwrap();
    webview_page::publish(id, "first", Vec::new());
    pages::stage_html(id, html.into());
    let bootstrap = webview_state::bootstrap(id) + &webview_page::bootstrap(id);
    let rev = pages::html_rev(id).unwrap();
    let (incarnation, _browser) = super::super::browsers::ready_fixture(id, id, rev);
    webview_page::publish(id, "second", Vec::new());
    assert!(!pages::resume_chat(
        id,
        "<!-- kamin-chat:other -->",
        "second"
    ));
    assert!(pages::resume_chat(id, html, "second"));
    pages::stage_html(id, html.into());
    assert_eq!(pages::html_rev(id), Some(rev));
    let batch = super::super::documents::pull(id, id, incarnation, epoch).unwrap();
    // A failed pull and an acknowledgement for the previous target must
    // both leave the control available. The next pull repeats only it.
    super::super::confirm_resume(id, id, epoch, "first");
    assert!(super::super::outbox::waits(id));
    let repeated = super::super::documents::pull(id, id, incarnation, epoch).unwrap();
    assert_eq!(repeated, batch);
    let resume: Value = serde_json::from_str(&repeated).unwrap();
    let seen = renderer(json!({"id":id,"bootstrap":bootstrap,"resume":resume,
        "transport":include_str!("../host/webview_transport.js")}));
    assert_eq!(seen["events"], json!(["old", "kamin-host-replaced", "new"]));
    assert_eq!(seen["serial"], json!([1, 2]));
    assert_eq!(seen["confirmed"], "second");
    super::super::confirm_resume(id, id, epoch, "second");
    assert!(!super::super::outbox::waits(id));
    assert_eq!(
        seen["sent"],
        json!(["before", "0123456789".repeat(12) + "done"])
    );
    super::super::browsers::dispose_owner_now(id, id);
    pages::drop_html(id);
}

#[test]
fn shown_chat_bypasses_pending_posts_only_for_the_delivered_switch() {
    let id = crate::host::webview_documents::CHAT_VIEW_ID;
    let receipt = renderer(json!({
        "id":id,"choice":true,
        "bootstrap": "window.__kaminDocument=17;window.__kaminTarget={owner:'claudeBridgeChat',document:'child'}",
        "transport":include_str!("../host/webview_transport.js")
    }));
    assert_eq!(
        receipt,
        json!([{"__view":id, "owner":id, "document":17, "page":"child",
        "__kaminShown":{"session":"session-A", "choice":29, "tab":"tab-A"}}])
    );
}

#[test]
fn caret_of_another_chat_or_an_old_bundle_cannot_take_the_keys() {
    let transport = include_str!("../host/webview_transport.js")
        .replace("/*__TAKES__*/", include_str!("../host/webview_takes.js"));
    let answers = renderer(json!({
        "id":crate::host::webview_documents::CHAT_VIEW_ID, "caret":true,
        "bootstrap":"window.__kaminDocument=17;window.__kaminTarget={owner:'claudeBridgeChat',document:'child'}",
        "transport":transport
    }));
    assert_eq!(answers, json!([false, true, false]));
}
