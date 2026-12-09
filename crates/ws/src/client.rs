//! Транспорт: blocking tungstenite, ОДИН io-поток на сокет.
//! Урок первой версии: два WebSocket-вью поверх try_clone() TcpStream —
//! unsound (reader авто-шлёт pong в тот же поток байт, что и writer:
//! интерливинг фреймов → тихая порча → зависшие ответы). Теперь один
//! WebSocket: цикл читает с read-timeout и между тиками сливает outbox.
//! Реконнект НЕ здесь: владелец (shell) пересоздаёт клиента, получив свежий
//! {port,token} от сайдкар-супервизора (hostEndpoint.onChanged-семантика).

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, TryRecvError, channel};
use std::time::Duration;

use serde_json::Value;
use tungstenite::protocol::CloseFrame;
use tungstenite::protocol::frame::coding::CloseCode;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Message, WebSocket, connect};

use crate::endpoint::{Endpoint, EventListener, HostRequestHandler, RequestResult};
use crate::frame::RpcFrame;

pub const RETRY_DELAY_MS: u64 = 700; // host-rpc.ts:17
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
/// Тик io-цикла: максимум столько исходящий кадр ждёт отправки.
const IO_TICK: Duration = Duration::from_millis(15);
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

        // read-timeout превращает блокирующий read в тик io-цикла;
        // write-timeout не даёт хосту, который не читает, держать поток вечно.
        match socket.get_ref() {
            MaybeTlsStream::Plain(stream) => stream
                .set_read_timeout(Some(IO_TICK))
                .and_then(|()| stream.set_write_timeout(Some(WRITE_TIMEOUT)))
                .map_err(|e| format!("set socket timeouts: {e}")),
            _ => Err("loopback ws must be plain tcp".to_string()),
        }?;

        let (writer_tx, writer_rx) = channel::<String>();
        let endpoint = Arc::new(Endpoint::new(writer_tx, on_event, on_host_request));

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
        self.disconnect_requested.store(true, Ordering::Relaxed);
    }

    /// Блокирующий запрос (звать НЕ из UI-потока; из GPUI — background executor).
    pub fn request(&self, method: &str, params: Vec<Value>) -> RequestResult {
        self.request_within(method, params, REQUEST_TIMEOUT)
    }

    /// A request that times out is forgotten: a late answer matches nothing.
    fn request_within(&self, method: &str, params: Vec<Value>, timeout: Duration) -> RequestResult {
        let (id, rx) = self.endpoint.start_request(method, params);
        match rx.recv_timeout(timeout) {
            Ok(r) => r,
            Err(RecvTimeoutError::Timeout) => {
                self.endpoint.cancel(id);
                Err(format!("request timeout: {method}"))
            }
            Err(RecvTimeoutError::Disconnected) => Err(LOST.into()),
        }
    }

    /// Fire-and-forget (kamin:pty:write / resize — FORWARDED_SEND_CHANNELS).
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

/// The connection's only socket user: writes a bounded batch, then reads.
struct Io {
    ws: Socket,
    outbox: Receiver<String>,
    queued: Arc<AtomicUsize>,
    trace: bool,
}

impl Io {
    /// Serve the socket until it ends; returns why, for the pending calls.
    #[allow(
        clippy::print_stderr,
        reason = "preserve transport tracing until configuration and logging are passed explicitly"
    )]
    fn run(mut self, ep: &Endpoint, disconnect: &AtomicBool) -> String {
        loop {
            if disconnect.load(Ordering::Relaxed) {
                let _ = self.ws.close(None);
                return LOST.into();
            }
            if let Some(reason) = self.write_batch() {
                return reason;
            }
            // pong на ping tungstenite шлёт сам — безопасно: сокет один
            match self.ws.read() {
                Ok(Message::Text(text)) => {
                    // Диагностика затора доставки: большие кадры видны без сниффера.
                    if self.trace || text.len() > 256 * 1024 {
                        eprintln!("[ws-io] recv {} KB", text.len() / 1024);
                    }
                    match serde_json::from_str::<RpcFrame>(text.as_str()) {
                        Ok(frame) => ep.dispatch(frame),
                        Err(e) => {
                            return self.refuse(format!("invalid RPC frame from kamin-host: {e}"));
                        }
                    }
                }
                Ok(Message::Close(frame)) => {
                    return match frame {
                        Some(f) => format!(
                            "kamin-host closed the connection ({} {})",
                            u16::from(f.code),
                            f.reason
                        ),
                        None => "kamin-host closed the connection".into(),
                    };
                }
                Ok(_) => {} // ping/pong/binary
                Err(tungstenite::Error::Io(e))
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) => {}
                Err(e) => return format!("{LOST}: {e}"),
            }
        }
    }

    /// Write up to WRITES_PER_TICK queued frames; Some(reason) ends the connection.
    #[allow(
        clippy::print_stderr,
        reason = "preserve transport tracing until configuration and logging are passed explicitly"
    )]
    fn write_batch(&mut self) -> Option<String> {
        for _ in 0..WRITES_PER_TICK {
            let text = match self.outbox.try_recv() {
                Ok(text) => text,
                Err(TryRecvError::Empty) => return None,
                Err(TryRecvError::Disconnected) => {
                    let _ = self.ws.close(None);
                    return Some(LOST.into());
                }
            };
            if self.trace {
                let dbg: String = text.chars().take(90).collect();
                eprintln!("[ws-io] send: {dbg}");
            }
            let size = text.len();
            let sent = self.ws.send(Message::text(text));
            self.queued.fetch_sub(size, Ordering::AcqRel);
            if let Err(e) = sent {
                return Some(format!("{LOST}: write failed: {e}"));
            }
        }
        None
    }

    /// Close with 1007 (invalid data) and return the reason.
    fn refuse(&mut self, reason: String) -> String {
        let _ = self.ws.close(Some(CloseFrame {
            code: CloseCode::Invalid,
            reason: "invalid RPC frame".into(),
        }));
        let _ = self.ws.flush();
        reason
    }
}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;
