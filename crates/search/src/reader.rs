//! Checks the request between chunks, even if the file contains no matches.
use encoding_rs_io::DecodeReaderBytesBuilder;
use grep_regex::RegexMatcher;
use grep_searcher::{Searcher, Sink};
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

impl<F: Fn() -> bool> SearchReader<F> {
    pub(crate) fn search(
        &mut self,
        matcher: &RegexMatcher,
        searcher: &mut Searcher,
        sink: impl Sink<Error = io::Error>,
    ) -> io::Result<()> {
        if !searcher.multi_line_with_matcher(matcher) {
            return searcher.search_reader(matcher, self, sink);
        }

        // Like grep-searcher's file reader, reserve room for the file and EOF
        // probe so read_to_end needn't double a large allocation.
        let mut bytes = Vec::new();
        if let Ok(metadata) = self.input.metadata()
            && let Ok(len) = usize::try_from(metadata.len())
            && let Some(capacity) = len.checked_add(1)
        {
            bytes
                .try_reserve_exact(capacity)
                .map_err(io::Error::other)?;
        }
        DecodeReaderBytesBuilder::new()
            .utf8_passthru(true)
            .strip_bom(true)
            .bom_override(true)
            .build(self)
            .read_to_end(&mut bytes)?;
        searcher.search_slice(matcher, &bytes, sink)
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
