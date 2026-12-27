//! Корреляционное ядро RpcEndpoint (rpc.ts, 1:1 семантика), без сокета:
//! - request(): id-корреляция, ответ через канал
//! - хэндлеры host→клиент запросов (переживают реконнект — храним снаружи)
//! - fail_all() на разрыв ("kamin-host connection lost")
//!
//! Транспорт (tungstenite) — client.rs.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};

use serde_json::Value;

use crate::frame::RpcFrame;
use crate::request::{Completion, RequestError};

pub type RequestResult = Result<Value, String>;
/// Ответ на host→клиент запрос: сразу или отложенно (диалоги ждут юзера —
/// хендлер вернёт Later и позже вызовет `respond(id, …)`).
pub enum HostReply {
    Now(RequestResult),
    Later,
}
pub type HostRequestHandler = Arc<dyn Fn(u64, &str, &[Value]) -> HostReply + Send + Sync>;
pub type EventListener = Arc<dyn Fn(&str, &Value) + Send + Sync>;

#[derive(Default)]
struct Shared {
    next_id: u64,
    pending: HashMap<u64, Completion>,
}

/// Unsent bytes one connection may hold before new frames are refused: a host
/// that stops reading would otherwise grow the shell's memory without bound.
pub const MAX_QUEUED_BYTES: usize = 64 * 1024 * 1024;

/// Ядро одного подключения. Живёт ровно столько, сколько живёт сокет
/// (реконнект = новый Endpoint, как новый RpcEndpoint в host-rpc.ts).
pub struct Endpoint {
    shared: Mutex<Shared>,
    /// Serialized frames for the IO thread, in send order.
    outbox: Sender<String>,
    wake: Option<smol::channel::Sender<()>>,
    /// Bytes in `outbox` not yet written; the IO thread subtracts what it sends.
    queued: Arc<AtomicUsize>,
    limit: usize,
    pub on_event: EventListener,
    pub on_host_request: HostRequestHandler,
}

impl Endpoint {
    pub fn new(
        outbox: Sender<String>,
        on_event: EventListener,
        on_host_request: HostRequestHandler,
    ) -> Self {
        Self::with_outbox_limit(outbox, on_event, on_host_request, MAX_QUEUED_BYTES)
    }

    pub fn with_outbox_limit(
        outbox: Sender<String>,
        on_event: EventListener,
        on_host_request: HostRequestHandler,
        limit: usize,
    ) -> Self {
        Self {
            shared: Mutex::new(Shared::default()),
            outbox,
            wake: None,
            queued: Arc::default(),
            limit,
            on_event,
            on_host_request,
        }
    }

    pub(crate) fn with_wake(mut self, wake: smol::channel::Sender<()>) -> Self {
        self.wake = Some(wake);
        self
    }

    pub(crate) fn wake(&self) {
        if let Some(wake) = &self.wake {
            // A full channel already has a wake pending for this batch.
            let _ = wake.try_send(());
        }
    }

    /// The unsent-byte counter the transport decrements after each write.
    pub(crate) fn queued_bytes(&self) -> Arc<AtomicUsize> {
        self.queued.clone()
    }

    /// Отправляет req и возвращает receiver результата. A request that cannot
    /// be queued gets its error at once and leaves no pending entry.
    pub fn request(&self, method: &str, params: Vec<Value>) -> Receiver<RequestResult> {
        self.start_request_with_wake(method, params, None).1
    }

    pub(crate) fn start_request_with_wake(
        &self,
        method: &str,
        params: Vec<Value>,
        wake: Option<smol::channel::Sender<()>>,
    ) -> (u64, Receiver<RequestResult>) {
        let (tx, rx) = channel();
        (
            self.start(method, params, Completion::Plain { result: tx, wake }),
            rx,
        )
    }
    pub(crate) fn start(&self, method: &str, params: Vec<Value>, completion: Completion) -> u64 {
        let id = {
            let mut s = self.shared.lock().unwrap();
            s.next_id += 1;
            let id = s.next_id;
            s.pending.insert(id, completion);
            id
        };
        let sent = self.post(&RpcFrame::Req {
            id,
            method: method.into(),
            params,
        });
        if let Err(error) = sent {
            let tx = self.shared.lock().unwrap().pending.remove(&id);
            if let Some(tx) = tx {
                tx.finish(Err(RequestError::Unanswered(error)));
            }
        }
        id
    }

    /// A request whose answer nobody waits for (pty writes, closed views): no
    /// pending entry, so the host's reply is matched to nothing and dropped.
    pub fn notify(&self, method: &str, params: Vec<Value>) -> Result<(), String> {
        let id = {
            let mut s = self.shared.lock().unwrap();
            s.next_id += 1;
            s.next_id
        };
        self.post(&RpcFrame::Req {
            id,
            method: method.into(),
            params,
        })
    }

    #[cfg(test)]
    pub(crate) fn pending_count(&self) -> usize {
        self.shared.lock().unwrap().pending.len()
    }

    /// Queue one frame within the byte budget.
    fn post(&self, frame: &RpcFrame) -> Result<(), String> {
        let text =
            serde_json::to_string(frame).map_err(|e| format!("unserializable RPC frame: {e}"))?;
        let size = text.len();
        let before = self.queued.fetch_add(size, Ordering::AcqRel);
        if before > 0 && before + size > self.limit {
            self.queued.fetch_sub(size, Ordering::AcqRel);
            return Err(format!(
                "kamin-host outbox is full ({before} bytes unsent): the host is not reading"
            ));
        }
        self.outbox.send(text).map_err(|_| {
            self.queued.fetch_sub(size, Ordering::AcqRel);
            "kamin-host connection lost".to_string()
        })?;
        self.wake();
        Ok(())
    }
    pub(crate) fn cancel(&self, id: u64) {
        self.shared.lock().unwrap().pending.remove(&id);
    }

    /// Обработка входящего кадра (вызывается reader-потоком транспорта).
    pub fn dispatch(&self, frame: RpcFrame) {
        match frame {
            RpcFrame::Res {
                id,
                ok,
                value,
                error,
            } => {
                let tx = self.shared.lock().unwrap().pending.remove(&id);
                if let Some(tx) = tx {
                    let result = if ok {
                        Ok(value.unwrap_or(Value::Null))
                    } else {
                        Err(error.unwrap_or_else(|| "unknown error".into()))
                    };
                    tx.finish(result.map_err(RequestError::Rejected));
                }
            }
            RpcFrame::Evt { channel, payload } => (self.on_event)(&channel, &payload),
            RpcFrame::Req { id, method, params } => {
                // host→клиент запрос (shell.*) — ответить ОБЯЗАНЫ (plan/50 §2);
                // Later = диалог, ответ придёт через respond(id, …)
                match (self.on_host_request)(id, &method, &params) {
                    HostReply::Now(result) => self.respond(id, result),
                    HostReply::Later => {}
                }
            }
        }
    }

    /// Ответ на host→клиент запрос (немедленный или отложенный после Later).
    pub fn respond(&self, id: u64, result: RequestResult) {
        let res = match result {
            Ok(value) => RpcFrame::Res {
                id,
                ok: true,
                value: Some(value),
                error: None,
            },
            Err(e) => RpcFrame::Res {
                id,
                ok: false,
                value: None,
                error: Some(e),
            },
        };
        // The host waits on this id; a refusal here is logged by the transport
        // when it fails the connection, so there is nobody else to tell.
        let _ = self.post(&res);
    }

    /// Разрыв соединения: все висящие запросы получают ошибку (host-rpc.ts failAll).
    pub fn fail_all(&self, reason: &str) {
        let pending = std::mem::take(&mut self.shared.lock().unwrap().pending);
        for (_, tx) in pending {
            tx.finish(Err(RequestError::Unanswered(reason.to_string())));
        }
    }
}
