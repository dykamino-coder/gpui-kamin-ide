//! Editor teardown retains its snapshot receiver until the final renderer ACK.
use super::*;
use crate::host::{
    view_resolution, webview_documents, webview_editor, webview_page, webview_state,
};
use serde_json::json;

struct Editor {
    id: &'static str,
    owner: String,
    incarnation: u64,
    document: u64,
    _browser: Box<cef::sys::_cef_browser_t>,
}

impl Editor {
    fn new(id: &'static str) -> Self {
        let owner = json!(["editor", "audit.close", "test", id, false]).to_string();
        assert!(webview_page::register_editor(id, &owner));
        webview_page::publish(&owner, "editor-document", vec![]);
        webview_page::retain(id, true);
        webview_state::begin_document(&owner);
        let document = webview_state::document(&owner).unwrap();
        webview_documents::stage_html(&owner, "<p>editor</p>".into());
        let revision = webview_documents::html_rev(&owner).unwrap();
        let (incarnation, browser) = super::super::browsers::ready_fixture(id, &owner, revision);
        Self {
            id,
            owner,
            incarnation,
            document,
            _browser: browser,
        }
    }

    fn assert_retained(&self) {
        assert!(super::super::browsers::exists(self.id));
        assert_eq!(webview_state::document(&self.owner), Some(self.document));
        assert!(webview_documents::has_html(&self.owner));
        assert_eq!(
            webview_page::editor_owner(self.id).as_ref(),
            Some(&self.owner)
        );
        assert_eq!(
            webview_page::document_of(&self.owner).as_deref(),
            Some("editor-document")
        );
    }

    fn complete(&self) {
        let token = PENDING.lock().unwrap().get(self.id).unwrap().token;
        let message = json!({"__view":self.id,"__kaminState":true,"document":self.document,
            "sequence":1,"state":{"text":"last input"},"token":token});
        assert!(take_completed(self.id, &self.owner, self.incarnation + 1, &message).is_none());
        assert!(pending(self.id));
        let completed = take_completed(self.id, &self.owner, self.incarnation, &message).unwrap();
        finish(self.id, completed);
        assert!(!pending(self.id));
        assert!(!super::super::browsers::exists(self.id));
        assert!(webview_state::document(&self.owner).is_none());
        assert!(!webview_documents::has_html(&self.owner));
        assert!(webview_page::editor_owner(self.id).is_none());
        assert!(webview_page::document_of(&self.owner).is_none());
        assert!(!webview_page::retained(self.id));
        assert!(take_completed(self.id, &self.owner, self.incarnation, &message).is_none());
    }
}

#[test]
fn host_audit_editor_close_waits_for_final_snapshot_before_forgetting_owner() {
    let _serial = view_resolution::serial_test();
    let _cef = super::super::input::test_dispatch::capture();
    let editor = Editor::new("editor-close-final-ack");
    webview_editor::close(editor.id);
    let token = PENDING.lock().unwrap().get(editor.id).unwrap().token;
    editor.assert_retained();
    webview_editor::close(editor.id);
    assert_eq!(PENDING.lock().unwrap().get(editor.id).unwrap().token, token);
    editor.complete();
    webview_editor::close(editor.id);
    assert!(!pending(editor.id));
}

#[test]
fn host_audit_editor_close_timeout_keeps_receiver_for_retry() {
    let _serial = view_resolution::serial_test();
    let _cef = super::super::input::test_dispatch::capture();
    let editor = Editor::new("editor-close-timeout-retry");
    webview_editor::close(editor.id);
    PENDING.lock().unwrap().get_mut(editor.id).unwrap().started =
        Instant::now() - Duration::from_secs(3);
    watchdog();
    assert!(!pending(editor.id));
    editor.assert_retained();
    webview_editor::close(editor.id);
    assert!(pending(editor.id));
    editor.complete();
}

#[test]
fn host_audit_editor_without_renderer_is_forgotten_synchronously() {
    let _serial = view_resolution::serial_test();
    let id = "editor-close-no-renderer";
    let owner = json!(["editor", "audit.close", "test", id, false]).to_string();
    assert!(webview_page::register_editor(id, &owner));
    webview_page::retain(id, true);
    webview_state::begin_document(&owner);
    webview_documents::stage_html(&owner, "<p>not opened</p>".into());
    webview_editor::close(id);
    assert!(!pending(id));
    assert!(webview_state::document(&owner).is_none());
    assert!(!webview_documents::has_html(&owner));
    assert!(webview_page::editor_owner(id).is_none());
    assert!(!webview_page::retained(id));
}

/// The shell counted a new document under a living page: that page can neither
/// send nor give its last state for the new one, and used to stay for good.
#[test]
fn a_page_whose_document_was_turned_away_is_replaced() {
    let _serial = view_resolution::serial_test();
    let _cef = super::super::input::test_dispatch::capture();
    for answered in [true, false] {
        let editor = Editor::new(if answered {
            "dead-page-answers"
        } else {
            "dead-page-silent"
        });
        let served = editor.document;
        super::super::browsers::serve(editor.id, &editor.owner, editor.incarnation, || {
            webview_state::begin_document(&editor.owner);
        })
        .unwrap();
        let page = webview_state::document(&editor.owner).unwrap();
        assert_ne!(page, served);
        webview_state::begin_document(&editor.owner);
        super::super::browsers::dispose(editor.id);
        let mut pending_now = PENDING.lock().unwrap();
        let waiting = pending_now.get_mut(editor.id).unwrap();
        assert_eq!(waiting.document, page, "asked for a state it does not have");
        let token = waiting.token;
        waiting.started = Instant::now() - Duration::from_secs(3);
        drop(pending_now);
        if answered {
            // The page may even be older than the document served last.
            let message = json!({"document":served,"sequence":1,"token":token});
            finish(
                editor.id,
                take_completed(editor.id, &editor.owner, editor.incarnation, &message).unwrap(),
            );
        } else {
            watchdog();
        }
        assert!(!super::super::browsers::exists(editor.id));
        webview_editor::close(editor.id);
    }
}

#[test]
fn page_modal_close_does_not_wait_for_a_snapshot_from_a_hidden_renderer() {
    let _serial = view_resolution::serial_test();
    let _cef = super::super::input::test_dispatch::capture();
    let dialog = Editor::new("page-modal-ephemeral");
    webview_page::mark_modal(&dialog.owner);
    webview_editor::close(dialog.id);
    assert!(!pending(dialog.id));
    assert!(!super::super::browsers::exists(dialog.id));
    assert!(!webview_documents::has_html(&dialog.owner));
    assert!(webview_page::editor_owner(dialog.id).is_none());
    assert!(!webview_page::retained(dialog.id));
}
