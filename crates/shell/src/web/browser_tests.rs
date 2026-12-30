use super::*;

#[test]
fn a_frame_opened_across_a_restart_cannot_publish_to_the_replacement() {
    let id = "replaced-during-frame";
    let request = || {
        RUNTIME
            .lock()
            .unwrap()
            .request(id, id, None, false, Instant::now())
            .unwrap()
    };
    let first = request();
    close(id);
    let second = request();
    let mut published = Vec::new();
    publish(id, first, || published.push(first));
    publish(id, second, || published.push(second));
    RUNTIME.lock().unwrap().dispose(id);
    assert_eq!(published, [second]);
}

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

#[test]
fn host_audit_external_main_load_and_frame_are_sufficient_without_injected_transport() {
    use cef::{ImplLoadHandler, rc::ConvertReturnValue};
    unsafe extern "C" fn is_main(_: *mut cef::sys::_cef_frame_t) -> ::std::os::raw::c_int {
        1
    }
    // CEF supplies this C interface to the production load callback.
    let mut raw = Box::new(unsafe { std::mem::zeroed::<cef::sys::_cef_frame_t>() });
    raw.is_main = Some(is_main);
    let id = "host-audit-external-document";
    let now = Instant::now();
    let token = RUNTIME
        .lock()
        .unwrap()
        .request(id, id, None, false, now)
        .unwrap();
    // A loading renderer is enough here: the real callback supplies the proof.
    navigating(id, token, "https://example.org/");
    proof(id, token, false, true);
    let mut frame: cef::Frame = (&mut *raw as *mut cef::sys::_cef_frame_t).wrap_result();
    let load = super::super::browser_load::ViewLoad::new(id.into(), token);
    load.on_load_end(None, Some(&mut frame), 200);
    let runtime = RUNTIME.lock().unwrap();
    assert!(runtime.entries[id].js);
    assert!(runtime.entries[id].frame);
    drop(runtime);
    dispose(id);
}

#[test]
fn host_audit_hidden_renderer_is_suspended_only_once_across_multiple_ttl_periods() {
    let id = "host-audit-reap-once";
    let owner = serde_json::json!(["editor", "audit", "ttl", id, false]).to_string();
    let _serial = crate::host::view_resolution::serial_test();
    crate::host::webview_page::register_editor(id, &owner);
    let now = Instant::now();
    RUNTIME
        .lock()
        .unwrap()
        .request(id, &owner, None, false, now)
        .unwrap();
    let empty = std::collections::HashSet::new();
    super::super::lifecycle::reap_hidden_at(
        super::reapable()
            .into_iter()
            .filter(|candidate| candidate == id)
            .collect(),
        &empty,
        &empty,
        now,
    );
    super::super::lifecycle::reap_hidden_at(
        super::reapable()
            .into_iter()
            .filter(|candidate| candidate == id)
            .collect(),
        &empty,
        &empty,
        now + std::time::Duration::from_secs(21),
    );
    let token = RUNTIME.lock().unwrap().entries[id].incarnation;
    for seconds in [42, 63, 84] {
        super::super::lifecycle::reap_hidden_at(
            super::reapable()
                .into_iter()
                .filter(|candidate| candidate == id)
                .collect(),
            &empty,
            &empty,
            now + std::time::Duration::from_secs(seconds),
        );
        assert_eq!(RUNTIME.lock().unwrap().entries[id].incarnation, token);
    }
    crate::host::webview_editor::close(id);
}
