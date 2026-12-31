//! The document worker posts the request in order. The provider task
//! owns the correlation from that point until reply, cancellation or timeout.
use super::*;
use kamin_ws::{PendingRequest, RequestResult};

struct Flight {
    request: PendingRequest,
    wake: Receiver<()>,
}
pub(crate) struct Query {
    text: Arc<Rope>,
    posted: Receiver<Flight>,
}
pub(in crate::state::extension_documents) struct Language {
    text: Weak<Rope>,
    method: &'static str,
    at: lsp_types::Position,
    post: Sender<Flight>,
}

impl Outbox {
    pub(crate) fn query(
        &self,
        uri: &str,
        owner: &str,
        method: &'static str,
        at: lsp_types::Position,
        text: &Rope,
    ) -> Query {
        let (query, job) = Query::pair(method, at, text);
        if let Some(client) = crate::host_link::client() {
            self.send(&client, uri, owner, job);
        }
        query
    }
}

impl Query {
    pub(super) fn pair(method: &'static str, at: lsp_types::Position, text: &Rope) -> (Self, Work) {
        let (post, posted) = bounded(1);
        let text = Arc::new(text.clone());
        let command = Language {
            text: Arc::downgrade(&text),
            method,
            at,
            post,
        };
        (Self { text, posted }, Work::Query(command))
    }

    pub(crate) async fn response(self, timeout: impl Future<Output = ()>) -> Option<RequestResult> {
        smol::future::or(
            async move {
                let flight = self.posted.recv().await.ok()?;
                drop(self.text);
                flight.wake.recv().await.ok()?;
                flight.request.poll()
            },
            async move {
                timeout.await;
                Some(Err("Language request timed out".into()))
            },
        )
        .await
    }
}

impl Language {
    pub(super) fn cancelled(&self) -> bool {
        self.post.is_closed()
    }
    pub(super) fn matches(&self, text: &Rope) -> bool {
        self.text
            .upgrade()
            .is_some_and(|expected| expected.as_ref() == text)
    }
    pub(super) fn post(self, client: &WsClient, uri: &str) {
        if self.post.is_closed() {
            return;
        }
        let (wake, rx) = bounded(1);
        let request = client.request_pending_with_wake(
            self.method,
            vec![json!(uri), json!(self.at.line), json!(self.at.character)],
            wake,
        );
        // If cancellation won the race, dropping the unsent flight removes
        // its correlation immediately. No task or thread waits on its behalf.
        let _ = self.post.try_send(Flight { request, wake: rx });
    }
}

#[test]
fn extension_documents_cancelling_a_queued_query_releases_its_rope() {
    let text = Rope::from_str("test");
    let (query, Work::Query(command)) = Query::pair("kamin:lang:hover", Default::default(), &text)
    else {
        panic!()
    };
    assert!(command.matches(&text));
    drop(query);
    assert!(!command.matches(&text));
    assert!(command.post.is_closed());
}
