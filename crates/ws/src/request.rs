//! Отменяемый неблокирующий RPC: истечение срока освобождает корреляцию.
use crate::{Endpoint, RequestResult};
use serde_json::Value;
use std::sync::{
    Arc,
    mpsc::{Receiver, TryRecvError},
};

pub struct PendingRequest {
    endpoint: Arc<Endpoint>,
    id: u64,
    result: Receiver<RequestResult>,
}

impl PendingRequest {
    pub(crate) fn new(endpoint: Arc<Endpoint>, method: &str, params: Vec<Value>) -> Self {
        let (id, result) = endpoint.start_request(method, params);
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
