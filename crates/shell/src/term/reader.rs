//! The parser consumes every byte even while the tab is hidden.

use super::{Proxy, io::Events, proxy::Shared};
use alacritty_terminal::{Term, vte::ansi::Processor};
use std::io::{self, Read};
use std::sync::{Arc, Mutex};

pub(super) fn run(
    reader: impl Read,
    grid: Arc<Mutex<Term<Proxy>>>,
    shared: Arc<Shared>,
    events: Events,
) {
    let mut parser: Processor = Processor::new();
    if let Err(error) = consume(reader, |data| {
        {
            let mut term = grid.lock().unwrap();
            parser.advance(&mut *term, data);
            shared.publish(&term);
        }
        shared.changed(&events);
    }) {
        events.error("read", error);
    }
}

fn consume(mut reader: impl Read, mut accept: impl FnMut(&[u8])) -> io::Result<()> {
    let mut buf = [0; 8192];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => return Ok(()),
            Ok(n) => accept(&buf[..n]),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            #[cfg(windows)]
            Err(e) if matches!(e.raw_os_error(), Some(109 | 232)) => return Ok(()),
            Err(e) => return Err(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interrupted_read_resumes_and_real_errors_survive() {
        struct Script(bool);
        impl Read for Script {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                if std::mem::take(&mut self.0) {
                    return Err(io::ErrorKind::Interrupted.into());
                }
                buf[0] = 42;
                Ok(1)
            }
        }
        let mut data = Vec::new();
        consume(Script(true).take(1), |b| data.extend_from_slice(b)).unwrap();
        assert_eq!(data, [42]);
        struct Failure;
        impl Read for Failure {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::other("test"))
            }
        }
        assert_eq!(
            consume(Failure, |_| unreachable!())
                .unwrap_err()
                .to_string(),
            "test"
        );
    }
}
