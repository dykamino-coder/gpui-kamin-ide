//! Отменяемый неблокирующий RPC: истечение срока освобождает корреляцию.
use crate::{Endpoint, RequestResult};
use serde_json::Value;
use std::sync::{
    Arc,
    mpsc::{Receiver, Sender, TryRecvError},
};

/// A negative host reply is distinct from a transport error or a timeout.
#[derive(Debug, PartialEq, Eq)]
pub enum RequestError {
    Rejected(String),
    Unanswered(String),
}
impl RequestError {
    pub fn message(self) -> String {
        match self {
            Self::Rejected(s) | Self::Unanswered(s) => s,
        }
    }
}
pub(crate) enum Completion {
    Plain {
        result: Sender<RequestResult>,
        wake: Option<smol::channel::Sender<()>>,
    },
    Classified(Sender<Result<Value, RequestError>>),
}
impl Completion {
    pub fn finish(self, result: Result<Value, RequestError>) {
        match self {
            Self::Plain { result: tx, wake } => {
                let _ = tx.send(result.map_err(RequestError::message));
                if let Some(wake) = wake {
                    let _ = wake.try_send(());
                }
            }
            Self::Classified(tx) => {
                let _ = tx.send(result);
            }
        }
    }
}

pub struct PendingRequest {
    endpoint: Arc<Endpoint>,
    id: u64,
    result: Receiver<RequestResult>,
}

impl PendingRequest {
    pub(crate) fn new(endpoint: Arc<Endpoint>, method: &str, params: Vec<Value>) -> Self {
        Self::with_wake(endpoint, method, params, None)
    }

    pub(crate) fn with_wake(
        endpoint: Arc<Endpoint>,
        method: &str,
        params: Vec<Value>,
        wake: Option<smol::channel::Sender<()>>,
    ) -> Self {
        let (id, result) = endpoint.start_request_with_wake(method, params, wake);
        Self {
            endpoint,
            id,
            result,
        }
    }

    pub fn poll(&self) -> Option<RequestResult> {
        match self.result.try_recv() {
            Ok(result) => Some(result),
            Err(TryRecvError::Empty) => None,
            Err(TryRecvError::Disconnected) => Some(Err("RPC result disconnected".into())),
        }
    }
}

impl Drop for PendingRequest {
    fn drop(&mut self) {
        self.endpoint.cancel(self.id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{HostReply, RpcFrame};
    use serde_json::json;
    use std::sync::mpsc;

    fn endpoint(limit: usize) -> (Arc<Endpoint>, mpsc::Receiver<String>) {
        let (tx, rx) = mpsc::channel();
        (
            Arc::new(Endpoint::with_outbox_limit(
                tx,
                Arc::new(|_, _| {}),
                Arc::new(|_, _, _| HostReply::Later),
                limit,
            )),
            rx,
        )
    }

    fn answer(endpoint: &Endpoint, id: u64) {
        endpoint.dispatch(RpcFrame::Res {
            id,
            ok: true,
            value: Some(json!(id)),
            error: None,
        });
    }

    #[test]
    fn list_retry_only_a_reply_proves_a_refusal() {
        let (ep, _frames) = endpoint(8192);
        let (tx, rx) = mpsc::channel();
        let id = ep.start("x", vec![], Completion::Classified(tx.clone()));
        ep.start("y", vec![], Completion::Classified(tx));
        ep.dispatch(RpcFrame::Res {
            id,
            ok: false,
            value: None,
            error: Some("lost".into()),
        });
        ep.fail_all("lost");
        assert_eq!(
            rx.recv().unwrap(),
            Err(RequestError::Rejected("lost".into()))
        );
        assert_eq!(
            rx.recv().unwrap(),
            Err(RequestError::Unanswered("lost".into()))
        );
    }

    #[test]
    fn completion_before_wait_keeps_signal_and_result() {
        let (ep, _outbox) = endpoint(1024);
        let (tx, rx) = smol::channel::bounded(1);
        let pending = PendingRequest::with_wake(ep.clone(), "test", vec![], Some(tx));
        answer(&ep, 1);
        assert_eq!(rx.try_recv(), Ok(()));
        assert_eq!(pending.poll(), Some(Ok(json!(1))));
        assert_eq!(ep.pending_count(), 0);
    }

    #[test]
    fn waiting_request_is_woken_by_response() {
        let (ep, _outbox) = endpoint(1024);
        let (tx, rx) = smol::channel::bounded(1);
        let pending = PendingRequest::with_wake(ep.clone(), "test", vec![], Some(tx));
        assert!(pending.poll().is_none());
        assert!(rx.try_recv().is_err());
        answer(&ep, 1);
        assert_eq!(rx.try_recv(), Ok(()));
        assert_eq!(pending.poll(), Some(Ok(json!(1))));
    }

    #[test]
    fn coalesced_wake_keeps_every_completed_result() {
        let (ep, _outbox) = endpoint(4096);
        let (tx, rx) = smol::channel::bounded(1);
        let requests: Vec<_> = (0..8)
            .map(|_| PendingRequest::with_wake(ep.clone(), "test", vec![], Some(tx.clone())))
            .collect();
        for id in 1..=8 {
            answer(&ep, id);
        }
        assert_eq!(rx.try_recv(), Ok(()));
        assert!(rx.try_recv().is_err());
        for (index, request) in requests.iter().enumerate() {
            assert_eq!(request.poll(), Some(Ok(json!(index + 1))));
        }
        assert_eq!(ep.pending_count(), 0);
    }

    #[test]
    fn disconnect_wakes_and_fails_every_pending_request() {
        let (ep, _outbox) = endpoint(1024);
        let (tx, rx) = smol::channel::bounded(1);
        let first = PendingRequest::with_wake(ep.clone(), "a", vec![], Some(tx.clone()));
        let second = PendingRequest::with_wake(ep.clone(), "b", vec![], Some(tx));
        ep.fail_all("disconnected");
        assert_eq!(rx.try_recv(), Ok(()));
        assert_eq!(first.poll(), Some(Err("disconnected".into())));
        assert_eq!(second.poll(), Some(Err("disconnected".into())));
        assert_eq!(ep.pending_count(), 0);
    }

    #[test]
    fn closed_outbox_wakes_with_immediate_failure() {
        let (ep, outbox) = endpoint(1024);
        drop(outbox);
        let (tx, rx) = smol::channel::bounded(1);
        let pending = PendingRequest::with_wake(ep.clone(), "test", vec![], Some(tx));
        assert_eq!(rx.try_recv(), Ok(()));
        assert_eq!(
            pending.poll(),
            Some(Err("kamin-host connection lost".into()))
        );
        assert_eq!(ep.pending_count(), 0);
    }

    #[test]
    fn full_outbox_wakes_only_refused_request() {
        let (ep, _outbox) = endpoint(1);
        let (tx, rx) = smol::channel::bounded(1);
        let first = PendingRequest::with_wake(ep.clone(), "a", vec![], Some(tx.clone()));
        let refused = PendingRequest::with_wake(ep.clone(), "b", vec![], Some(tx));
        assert_eq!(rx.try_recv(), Ok(()));
        assert!(
            refused
                .poll()
                .unwrap()
                .unwrap_err()
                .contains("outbox is full")
        );
        assert!(first.poll().is_none());
        assert_eq!(ep.pending_count(), 1);
    }

    #[test]
    fn cancelled_request_releases_correlation_without_wake() {
        let (ep, _outbox) = endpoint(1024);
        let (tx, rx) = smol::channel::bounded(1);
        let pending = PendingRequest::with_wake(ep.clone(), "test", vec![], Some(tx));
        drop(pending);
        answer(&ep, 1);
        ep.fail_all("disconnected");
        assert_eq!(ep.pending_count(), 0);
        assert!(rx.try_recv().is_err());
    }
}
