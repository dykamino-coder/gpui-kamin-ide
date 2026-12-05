//! The actual CEF reload predicate must observe every document lifetime.
#[test]
fn host_audit_forget_then_first_html_reloads_the_live_browser() {
    let id = "audit-document-lifetime";
    let now = std::time::Instant::now();
    let mut runtime = super::runtime::Runtime::<()>::default();
    runtime.request(id, id, None, false, now).unwrap();
    crate::ui::chat_webview::stage_html(id, "old DOM".into());
    assert!(runtime.changed(id, crate::ui::chat_webview::html_rev(id), now));
    // Observation cannot commit a renderer revision before its handoff completes.
    assert!(runtime.changed(id, crate::ui::chat_webview::html_rev(id), now));
    runtime.suspend(id);
    runtime
        .request(id, id, crate::ui::chat_webview::html_rev(id), false, now)
        .unwrap();
    assert!(!runtime.changed(id, crate::ui::chat_webview::html_rev(id), now));
    crate::ui::chat_webview::drop_html(id);
    crate::ui::chat_webview::stage_html(id, "new DOM".into());
    assert!(
        runtime.changed(id, crate::ui::chat_webview::html_rev(id), now),
        "live CEF retained the forgotten DOM"
    );
    runtime.suspend(id);
    runtime
        .request(id, id, crate::ui::chat_webview::html_rev(id), false, now)
        .unwrap();
    assert!(!runtime.changed(id, crate::ui::chat_webview::html_rev(id), now));
    crate::ui::chat_webview::drop_html(id);
}
