use super::*;

#[test]
fn host_audit_h19_close_cancels_pending_creation() {
    let id = "host-audit-pending-creation";
    RUNTIME
        .lock()
        .unwrap()
        .request(id, id, None, false, Instant::now());
    close(id);
    assert!(!claimed(id));
    RUNTIME.lock().unwrap().dispose(id);
}

#[test]
fn host_audit_stale_owner_cleanup_preserves_new_renderer() {
    let id = "host-audit-owner-cleanup";
    RUNTIME
        .lock()
        .unwrap()
        .request(id, "new-owner", None, false, Instant::now());
    dispose_owner(id, "old-owner");
    assert!(claimed(id));
    dispose_owner(id, "new-owner");
    assert!(!claimed(id));
}

#[test]
fn host_audit_ready_cannot_cross_renderer_or_native_document() {
    let id = "host-audit-ready-address";
    crate::host::webview_state::begin_document(id);
    let document = crate::host::webview_state::document(id).unwrap();
    let first = RUNTIME
        .lock()
        .unwrap()
        .request(id, id, None, false, Instant::now())
        .unwrap();
    assert!(document_ready(id, first, document));
    close(id);
    let second = RUNTIME
        .lock()
        .unwrap()
        .request(id, id, None, false, Instant::now())
        .unwrap();
    assert!(!document_ready(id, first, document));
    assert!(!RUNTIME.lock().unwrap().entries[id].js);
    assert!(document_ready(id, second, document));
    crate::host::webview_state::begin_document(id);
    assert!(!document_ready(id, second, document));
    let current = crate::host::webview_state::document(id).unwrap();
    assert!(document_ready(id, second, current));
    dispose(id);
    crate::host::webview_state::forget(id);
}
