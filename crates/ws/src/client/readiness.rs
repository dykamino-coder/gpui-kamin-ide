use super::{Socket, WRITE_TIMEOUT};
use smol::{Async, Timer, block_on, channel::Receiver, future};
use std::{io, net::TcpStream, time::Instant};
use tungstenite::{Error, Result, stream::MaybeTlsStream};

/// A readiness registration only. The WebSocket remains the sole reader and
/// writer, including any bytes already buffered by its HTTP handshake.
pub(super) struct Readiness(Async<TcpStream>);

impl Readiness {
    pub(super) fn new(ws: &Socket) -> io::Result<Self> {
        let MaybeTlsStream::Plain(socket) = ws.get_ref() else {
            return Err(io::Error::other("loopback ws must be plain tcp"));
        };
        socket.set_nonblocking(true)?;
        Ok(Self(Async::new(socket.try_clone()?)?))
    }

    pub(super) fn wait(&self, pending: &Receiver<()>) -> io::Result<()> {
        block_on(future::or(self.0.readable(), async {
            pending.recv().await.map_err(io::Error::other)
        }))
    }

    /// Tungstenite buffers an incomplete write. Flush the remaining bytes
    /// under one deadline; sending the original frame again would duplicate it.
    pub(super) fn finish(&self, ws: &mut Socket, mut result: Result<()>) -> Result<()> {
        if result.is_ok() {
            return result;
        }
        let deadline = Instant::now() + WRITE_TIMEOUT;
        while matches!(&result, Err(Error::Io(e)) if e.kind() == io::ErrorKind::WouldBlock) {
            block_on(future::or(
                async {
                    #[allow(
                        clippy::disallowed_methods,
                        reason = "Socket thread uses block_on without a GPUI context"
                    )]
                    Timer::at(deadline).await;
                    Err(io::Error::from(io::ErrorKind::TimedOut))
                },
                self.0.writable(),
            ))?;
            result = ws.flush();
        }
        result
    }
}
