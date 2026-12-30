//! The page that follows the window has a Bridge tab id. The shell has a
//! session id. Only the extension knows both. It returns the shell choice
//! with the tab switch, and the page echoes it when that switch is visible.
use super::{webview_documents::CHAT_VIEW_ID, webview_owner, webview_page, webview_state};
use serde_json::Value;
use std::time::Instant;

#[derive(Debug, Clone)]
enum Source {
    Page(u64),
    // Setup, recovery, and pages that missed the original switch. The host
    // query is issued after setActive and releases only the current held keys.
    Query(Instant),
}

#[derive(Debug, Clone)]
pub(crate) struct Confirmation {
    session: String,
    source: Source,
    renderer: u64,
    page: String,
}

impl Confirmation {
    pub(crate) fn from_page(view: &str, envelope: &Value, shown: &Value) -> Option<Self> {
        if view != CHAT_VIEW_ID || envelope["owner"].as_str()? != webview_owner::key(view) {
            return None;
        }
        Some(Self {
            session: shown["session"].as_str()?.into(),
            source: Source::Page(shown["choice"].as_u64()?),
            renderer: envelope["document"].as_u64()?,
            page: envelope["page"].as_str()?.into(),
        })
    }

    pub(super) fn query(session: &str) -> Option<Self> {
        let owner = webview_owner::key(CHAT_VIEW_ID);
        Some(Self {
            session: session.into(),
            source: Source::Query(Instant::now()),
            renderer: webview_state::document(&owner)?,
            page: webview_page::document_of(&owner)?,
        })
    }

    // Revalidate on the UI thread. A queued receipt can outlive both the
    // page and the extension host even when the same chat stays selected.
    pub(crate) fn current_document(&self) -> bool {
        let owner = webview_owner::key(CHAT_VIEW_ID);
        webview_state::accepts_document(&owner, self.renderer)
            && webview_page::accepts(&owner, &self.page)
    }

    pub(crate) fn matches(
        &self,
        target: Option<&str>,
        choice: Option<u64>,
        began: Instant,
    ) -> bool {
        target == Some(self.session.as_str())
            && match self.source {
                Source::Page(number) => Some(number) == choice,
                Source::Query(at) => at >= began,
            }
    }
}
