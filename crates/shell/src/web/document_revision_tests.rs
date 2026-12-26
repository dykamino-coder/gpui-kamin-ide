//! The actual CEF reload predicate must observe every document lifetime.
#[test]
fn host_audit_forget_then_first_html_reloads_the_live_browser() {
    let id = "audit-document-lifetime";
    let now = std::time::Instant::now();
    let mut runtime = super::runtime::Runtime::<()>::default();
    runtime.request(id, id, None, false, now).unwrap();
    crate::host::webview_documents::stage_html(id, "old DOM".into());
    assert!(runtime.changed(id, crate::host::webview_documents::html_rev(id), now));
    // Observation cannot commit a renderer revision before its handoff completes.
    assert!(runtime.changed(id, crate::host::webview_documents::html_rev(id), now));
    runtime.suspend(id);
    runtime
        .request(
            id,
            id,
            crate::host::webview_documents::html_rev(id),
            false,
            now,
        )
        .unwrap();
    assert!(!runtime.changed(id, crate::host::webview_documents::html_rev(id), now));
    crate::host::webview_documents::drop_html(id);
    crate::host::webview_documents::stage_html(id, "new DOM".into());
    assert!(
        runtime.changed(id, crate::host::webview_documents::html_rev(id), now),
        "live CEF retained the forgotten DOM"
    );
    runtime.suspend(id);
    runtime
        .request(
            id,
            id,
            crate::host::webview_documents::html_rev(id),
            false,
            now,
        )
        .unwrap();
    assert!(!runtime.changed(id, crate::host::webview_documents::html_rev(id), now));
    crate::host::webview_documents::drop_html(id);
}
