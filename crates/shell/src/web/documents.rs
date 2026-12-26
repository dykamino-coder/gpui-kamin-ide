//! Native document addresses are captured under the renderer lifecycle lock.
use super::outbox::Address;
use crate::host::{webview_owner as owner, webview_page as page, webview_state as state};

pub(super) fn enqueue(id: &str, key: &str, revision: &str, json: String) -> bool {
    let mut body = Some(json);
    let accepted = super::browsers::with_owner(id, key, |incarnation| {
        if owner::view_id(key) != id || !page::accepts(key, revision) {
            return false;
        }
        let Some(document) = state::document(key) else {
            return false;
        };
        super::outbox::push(
            id,
            Address {
                owner: key.into(),
                document,
                incarnation,
            },
            body.take().unwrap(),
        )
    })
    .unwrap_or(false);
    if let Some(body) = body {
        super::outbox::reject(id, &body, "unavailable-document");
    }
    accepted
}

pub(super) fn pull(id: &str, key: &str, incarnation: u64, document: u64) -> Option<String> {
    super::pull::came(id);
    super::browsers::with_owner(id, key, |current| {
        (current == incarnation && state::accepts_document(key, document)).then(|| {
            super::outbox::take_all(
                id,
                &Address {
                    owner: key.into(),
                    document,
                    incarnation,
                },
            )
        })
    })
    .flatten()
}
