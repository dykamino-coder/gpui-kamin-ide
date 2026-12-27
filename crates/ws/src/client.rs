//! Транспорт: nonblocking tungstenite, ОДИН io-поток на сокет.
//! Урок первой версии: два WebSocket-вью поверх try_clone() TcpStream —
//! unsound (reader авто-шлёт pong в тот же поток байт, что и writer:
//! интерливинг фреймов → тихая порча → зависшие ответы). Теперь один
//! WebSocket: поток ждёт готовности сокета или уведомления от outbox.
//! Реконнект НЕ здесь: владелец (shell) пересоздаёт клиента, получив свежий
//! {port,token} от сайдкар-супервизора (hostEndpoint.onChanged-семантика).

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::time::Duration;

use serde_json::Value;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{WebSocket, connect};

use crate::endpoint::{Endpoint, EventListener, HostRequestHandler, RequestResult};
use crate::request::{Completion, RequestError};

pub const RETRY_DELAY_MS: u64 = 700; // host-rpc.ts:17
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
/// A write the host does not take within this long ends the connection.
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
/// Frames written per tick before the socket is read again, so a busy
/// producer cannot keep answers and the host's close from being read.
const WRITES_PER_TICK: usize = 64;
const LOST: &str = "kamin-host connection lost";

type Socket = WebSocket<MaybeTlsStream<std::net::TcpStream>>;

pub struct WsClient {
    endpoint: Arc<Endpoint>,
    disconnect_requested: Arc<AtomicBool>,
}

impl WsClient {
    pub fn request_pending(&self, method: &str, params: Vec<Value>) -> crate::PendingRequest {
        crate::PendingRequest::new(self.endpoint.clone(), method, params)
    }
    /// Wake a parked consumer after publishing the result, including queue refusal.
    pub fn request_pending_with_wake(
        &self,
        method: &str,
        params: Vec<Value>,
        wake: smol::channel::Sender<()>,
    ) -> crate::PendingRequest {
        crate::PendingRequest::with_wake(self.endpoint.clone(), method, params, Some(wake))
    }
    /// Подключение к `ws://127.0.0.1:{port}/rpc?token={token}`.
    /// `on_disconnect` дёргается один раз при смерти сокета (после fail_all).
    #[allow(
        clippy::print_stderr,
        clippy::disallowed_methods,
        reason = "preserve transport tracing until configuration and logging are passed explicitly"
    )]
    pub fn connect(
        port: u16,
        token: &str,
        on_event: EventListener,
        on_host_request: HostRequestHandler,
        on_disconnect: Arc<dyn Fn() + Send + Sync>,
    ) -> Result<Self, String> {
        let url = format!("ws://127.0.0.1:{port}/rpc?token={token}");
        let (socket, _resp) = connect(&url).map_err(|e| format!("ws connect: {e}"))?;

        let ready =
            readiness::Readiness::new(&socket).map_err(|e| format!("socket readiness: {e}"))?;
        let (wake, pending) = smol::channel::bounded(1);

        let (writer_tx, writer_rx) = channel::<String>();
        let endpoint =
            Arc::new(Endpoint::new(writer_tx, on_event, on_host_request).with_wake(wake));

        let ep = endpoint.clone();
        let queued = endpoint.queued_bytes();
        let disconnect_requested = Arc::new(AtomicBool::new(false));
        let disconnect = disconnect_requested.clone();
        std::thread::Builder::new()
            .name("kamin-ws-io".into())
            .spawn(move || {
                // KAMIN_WS_TRACE=1 — трассировка кадров (диагностика транспорта)
                let trace = std::env::var("KAMIN_WS_TRACE").is_ok_and(|v| v == "1");
                let io = Io {
                    ws: socket,
                    ready,
                    pending,
                    outbox: writer_rx,
                    queued,
                    trace,
                };
                let reason = io.run(&ep, &disconnect);
                if reason != LOST {
                    eprintln!("[ws-io] {reason}");
                }
                ep.fail_all(&reason);
                on_disconnect();
            })
            .map_err(|e| e.to_string())?;

        Ok(Self {
            endpoint,
            disconnect_requested,
        })
    }

    /// Close this connection on its IO thread; the owner's normal reconnect runs.
    pub fn disconnect(&self) {
        self.disconnect_requested.store(true, Ordering::Release);
        self.endpoint.wake();
    }

    /// Блокирующий запрос (звать НЕ из UI-потока; из GPUI — background executor).
    pub fn request(&self, method: &str, params: Vec<Value>) -> RequestResult {
        self.request_within(method, params, REQUEST_TIMEOUT)
    }

    /// A request that times out is forgotten: a late answer matches nothing.
    fn request_within(&self, method: &str, params: Vec<Value>, timeout: Duration) -> RequestResult {
        self.classified_within(method, params, timeout)
            .map_err(RequestError::message)
    }

    pub fn request_classified(
        &self,
        method: &str,
        params: Vec<Value>,
    ) -> Result<Value, RequestError> {
        self.classified_within(method, params, REQUEST_TIMEOUT)
    }

    fn classified_within(
        &self,
        method: &str,
        params: Vec<Value>,
        timeout: Duration,
    ) -> Result<Value, RequestError> {
        let (tx, rx) = channel();
        let id = self
            .endpoint
            .start(method, params, Completion::Classified(tx));
        match rx.recv_timeout(timeout) {
            Ok(r) => r,
            Err(RecvTimeoutError::Timeout) => {
                self.endpoint.cancel(id);
                Err(RequestError::Unanswered(format!(
                    "request timeout: {method}"
                )))
            }
            Err(RecvTimeoutError::Disconnected) => Err(RequestError::Unanswered(LOST.into())),
        }
    }

    /// Fire-and-forget.
    /// Нет ожидающей записи: ответ хоста ни с чем не сопоставляется.
    #[allow(
        clippy::print_stderr,
        reason = "a dropped notification has no caller to return the reason to"
    )]
    pub fn send(&self, method: &str, params: Vec<Value>) {
        if let Err(error) = self.endpoint.notify(method, params) {
            eprintln!("[ws-io] {method} not sent: {error}");
        }
    }

    /// Отложенный ответ на host→клиент запрос (после HostReply::Later).
    pub fn respond(&self, id: u64, result: RequestResult) {
        self.endpoint.respond(id, result);
    }
}

mod io;
mod readiness;

/// Only this thread reads or writes bytes, including automatic pongs.
struct Io {
    ws: Socket,
    ready: readiness::Readiness,
    pending: smol::channel::Receiver<()>,
    outbox: Receiver<String>,
    queued: Arc<AtomicUsize>,
    trace: bool,
}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;
