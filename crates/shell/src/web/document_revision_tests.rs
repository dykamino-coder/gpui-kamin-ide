//! The actual CEF reload predicate must observe every document lifetime.
#[test]
fn host_audit_forget_then_first_html_reloads_the_live_browser() {
    let id = "audit-document-lifetime";
    crate::ui::chat_webview::stage_html(id, "old DOM".into());
    assert!(super::html_changed(id));
    assert!(!super::html_changed(id));
    crate::ui::chat_webview::drop_html(id);
    crate::ui::chat_webview::stage_html(id, "new DOM".into());
    assert!(
        super::html_changed(id),
        "live CEF retained the forgotten DOM"
    );
    assert!(!super::html_changed(id));
    crate::ui::chat_webview::drop_html(id);
}
