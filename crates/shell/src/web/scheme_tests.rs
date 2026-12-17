//! Путь scheme main-frame/resource и IPC: снимок переживает смену HTML/браузера,
//! запоздалый документ и обратный порядок POST не меняют последнюю форму.

use crate::host::webview_documents::{stage_html, stored_html};
use crate::host::webview_inbound::submit;
use crate::host::webview_shim::vscode_api_shim;
use serde_json::json;

fn document(id: &str) -> (String, u64) {
    let html = super::document_html(
        id,
        cef::ResourceType::from(cef::sys::cef_resource_type_t::RT_MAIN_FRAME),
    )
    .unwrap();
    let revision = html
        .split("window.__kaminDocument=")
        .nth(1)
        .and_then(|s| s.split(';').next())
        .and_then(|s| s.parse().ok())
        .unwrap_or(1);
    (html, revision)
}

#[test]
fn host_audit_state_survives_document_rebuild_and_rejects_stale_writes() {
    let id = "host-audit-state";
    let send = |document, sequence, state| {
        submit(json!({
        "__view": id, "__kaminState": true, "document": document, "sequence": sequence, "state": state,
    }).to_string()) == "ok"
    };
    stage_html(id, format!("{}<form>first</form>", vscode_api_shim(id)));
    let (_, first) = document(id);
    assert!(send(first, 2, json!({"draft": "</script>\u{2028}"})));
    let resource = super::document_html(
        id,
        cef::ResourceType::from(cef::sys::cef_resource_type_t::RT_XHR),
    )
    .unwrap();
    assert!(resource.contains(&format!("window.__kaminDocument={first};")));
    assert!(send(first, 3, json!({"draft": "</script>\u{2028}"})));
    send(
        first,
        4,
        json!("я".repeat(crate::host::webview_state::MAX_SNAPSHOT_BYTES / 2)),
    );
    send(first, 1, json!({"draft": "late"}));
    stage_html(id, format!("{}<form>second</form>", vscode_api_shim(id)));
    let (html, second) = document(id);
    assert!(html.contains(r#"window.__kaminInitialState={"draft":"\u003c/script>\u2028"}"#));
    assert!(
        html.find("window.__kaminInitialState=").unwrap()
            < html.find("var s=window.__kaminInitialState").unwrap()
    );
    assert!(html.ends_with("<form>second</form>"));
    assert_ne!(first, second);
    assert!(!send(first, 50, json!({"draft": "old document"})));
    assert!(send(second, 1, json!(null)));
    assert!(
        stored_html(id)
            .unwrap()
            .contains("window.__kaminInitialState=null;")
    );
    assert_eq!(
        submit(json!({"__view":id,"__kaminState":true,"document":second,"sequence":2}).to_string()),
        "ok"
    );
    assert!(
        document(id)
            .0
            .contains("window.__kaminInitialState=undefined;")
    );
    stage_html(
        "host-audit-other-state",
        vscode_api_shim("host-audit-other-state"),
    );
    assert!(
        document("host-audit-other-state")
            .0
            .contains("window.__kaminInitialState=undefined;")
    );
}
