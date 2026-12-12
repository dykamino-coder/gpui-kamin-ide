//! Checks the request between chunks, even if the file contains no matches.
use std::fs::File;
use std::io::{self, Read};

pub(crate) struct SearchReader<F> {
    input: File,
    should_stop: F,
    stopped: bool,
}

impl<F> SearchReader<F> {
    pub(crate) fn new(input: File, should_stop: F) -> Self {
        Self {
            input,
            should_stop,
            stopped: false,
        }
    }

    pub(crate) fn stopped(&self) -> bool {
        self.stopped
    }
}

impl<F: Fn() -> bool> Read for SearchReader<F> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if (self.should_stop)() {
            self.stopped = true;
            // EOF here would turn a partial last line into a complete match.
            return Err(io::Error::other("search stopped"));
        }
        const CHUNK: usize = 64 * 1024;
        let len = buf.len().min(CHUNK);
        self.input.read(&mut buf[..len])
    }
}
