use super::{Io, LOST, WRITES_PER_TICK};
use crate::{Endpoint, RpcFrame};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc::TryRecvError,
};
use tungstenite::{
    Message,
    protocol::{CloseFrame, frame::coding::CloseCode},
};

impl Io {
    /// Serve the socket until it ends; returns why, for the pending calls.
    #[allow(
        clippy::print_stderr,
        reason = "preserve transport tracing until configuration and logging are passed explicitly"
    )]
    pub(super) fn run(mut self, ep: &Endpoint, disconnect: &AtomicBool) -> String {
        loop {
            // Clear the coalesced wake before checking both sources of work.
            let _ = self.pending.try_recv();
            if disconnect.load(Ordering::Acquire) {
                let _ = self.ws.close(None);
                return LOST.into();
            }
            let saturated = match self.write_batch() {
                Err(reason) => return reason,
                Ok(full) => full,
            };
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
                Ok(Message::Ping(_)) => {
                    let result = self.ws.flush();
                    if let Err(e) = self.ready.finish(&mut self.ws, result) {
                        return format!("{LOST}: pong failed: {e}");
                    }
                }
                Ok(_) => {}
                Err(tungstenite::Error::Io(e)) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    if !saturated && let Err(e) = self.ready.wait(&self.pending) {
                        return format!("{LOST}: {e}");
                    }
                }
                Err(e) => return format!("{LOST}: {e}"),
            }
        }
    }

    /// A full batch requires another pass even if no fresh wake arrives.
    #[allow(
        clippy::print_stderr,
        reason = "preserve transport tracing until configuration and logging are passed explicitly"
    )]
    fn write_batch(&mut self) -> Result<bool, String> {
        for _ in 0..WRITES_PER_TICK {
            let text = match self.outbox.try_recv() {
                Ok(text) => text,
                Err(TryRecvError::Empty) => return Ok(false),
                Err(TryRecvError::Disconnected) => {
                    let _ = self.ws.close(None);
                    return Err(LOST.into());
                }
            };
            if self.trace {
                let dbg: String = text.chars().take(90).collect();
                eprintln!("[ws-io] send: {dbg}");
            }
            let size = text.len();
            let sent = self.ws.send(Message::text(text));
            let sent = self.ready.finish(&mut self.ws, sent);
            self.queued.fetch_sub(size, Ordering::AcqRel);
            if let Err(e) = sent {
                return Err(format!("{LOST}: write failed: {e}"));
            }
        }
        Ok(true)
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
