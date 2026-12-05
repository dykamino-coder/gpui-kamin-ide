//! The production JS sender crosses the native snapshot receiver into a new bootstrap.
use super::*;
use crate::host::{view_resolution, webview_editor, webview_page, webview_state};
use serde_json::{Value, json};
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::Arc;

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
fn host_audit_handoff_last_pending_value_and_clear_reach_next_document() {
    let _serial = view_resolution::serial_test();
    for clear in [false, true] {
        let id = format!("handoff-native-{clear}");
        let owner = json!(["editor", "audit.handoff", "test", id, false]).to_string();
        assert!(webview_page::register_editor(&id, &owner));
        webview_state::bind(&id, "audit.provider");
        webview_state::begin_document(&id);
        let document = webview_state::document(&id).unwrap();
        let calls = Arc::new(AtomicU64::new(0));
        let completed = calls.clone();
        PENDING.lock().unwrap().insert(
            id.clone(),
            Pending {
                token: 17,
                owner: owner.clone(),
                incarnation: 23,
                document,
                started: Instant::now(),
                done: Box::new(move || {
                    completed.fetch_add(1, Ordering::Relaxed);
                }),
            },
        );
        let requests = renderer(json!({"id":id,"bootstrap":webview_state::bootstrap(&id),
            "transport":include_str!("../host/webview_transport.js"),
            "teardown":true,"clear":clear,"token":17}));
        let requests = requests.as_array().unwrap();
        let outstanding = &requests.iter().find(|r| r["url"] == "/__ipc").unwrap()["body"];
        let handoff = &requests.iter().find(|r| r["url"] == "/__handoff").unwrap()["body"];
        assert!(take_completed(&id, &owner, 22, handoff).is_none());
        let accepted = take_completed(&id, &owner, 23, handoff).unwrap();
        (accepted.done)();
        assert_eq!(calls.load(Ordering::Relaxed), 1);
        assert!(take_completed(&id, &owner, 23, handoff).is_none());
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
