//! Formats search results and bounds the bytes and records retained for delivery.
use crate::args::{Mode, Query};
use crate::reader::SearchReader;
use crate::run::Control;
use crate::snippets::Snippets;
use grep_printer::{Standard, StandardBuilder, Summary, SummaryBuilder, SummaryKind};
use grep_regex::RegexMatcher;
use grep_searcher::Searcher;
use std::io::{self, Write};
use std::path::Path;
use std::sync::Mutex;
use termcolor::NoColor;

/// Collects a prefix of output, including any partial record at the byte limit.
pub(crate) struct OutputBuffer {
    bytes: Vec<u8>,
    max_bytes: usize,
    max_records: usize,
    records: usize,
    terminator: u8,
    truncated: bool,
}

impl OutputBuffer {
    pub(crate) fn new(max_bytes: usize, max_records: usize, terminator: u8) -> Self {
        Self {
            bytes: Vec::new(),
            max_bytes,
            max_records,
            records: 0,
            terminator,
            truncated: false,
        }
    }

    fn accepted_prefix(&mut self, data: &[u8]) -> usize {
        let mut count = data.len().min(self.max_bytes - self.bytes.len());
        if self.max_records != 0 {
            if self.records == self.max_records {
                count = 0;
            } else {
                for (index, &byte) in data[..count].iter().enumerate() {
                    if byte == self.terminator {
                        self.records += 1;
                        if self.records == self.max_records {
                            count = index + 1;
                            break;
                        }
                    }
                }
            }
        }
        self.truncated |= count < data.len();
        count
    }

    pub(crate) fn append(&mut self, data: &[u8]) -> usize {
        let count = self.accepted_prefix(data);
        self.bytes.extend_from_slice(&data[..count]);
        count
    }

    pub(crate) fn append_blocks(
        &mut self,
        mut blocks: Vec<(std::path::PathBuf, Vec<u8>)>,
        file_separator: Option<Vec<u8>>,
    ) {
        // Path order by bytes: deterministic, and much cheaper than comparing
        // path components.
        blocks.sort_by(|a, b| a.0.as_os_str().cmp(b.0.as_os_str()));
        for (_, block) in blocks {
            if let Some(sep) = &file_separator
                && !self.is_empty()
            {
                self.append(sep);
                self.append(b"\n");
            }
            if !self.append_block(block) {
                break;
            }
        }
    }

    /// Reuse the first file's allocation while joining file blocks in path order.
    pub(crate) fn append_block(&mut self, mut block: Vec<u8>) -> bool {
        if !self.bytes.is_empty() {
            return self.append(&block) == block.len();
        }
        let count = self.accepted_prefix(&block);
        let complete = count == block.len();
        block.truncate(count);
        self.bytes = block;
        complete
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    pub(crate) fn take(&mut self) -> (Vec<u8>, bool) {
        self.records = 0;
        (
            std::mem::take(&mut self.bytes),
            std::mem::take(&mut self.truncated),
        )
    }
}

impl Write for OutputBuffer {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        let n = self.append(data);
        if n == 0 && !data.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::WriteZero,
                "search output limit reached",
            ));
        }
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// A `Vec` that a printer writes into and the worker drains after each file.
#[derive(Clone, Default)]
pub(crate) struct SharedBuf(std::sync::Arc<Mutex<Vec<u8>>>);

impl SharedBuf {
    pub(crate) fn take(&self) -> Vec<u8> {
        self.0
            .lock()
            .map(|mut b| std::mem::take(&mut *b))
            .unwrap_or_default()
    }
}

impl std::io::Write for SharedBuf {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut b) = self.0.lock() {
            b.extend_from_slice(data);
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// The printer of one worker thread, configured as ripgrep's `printer()`.
pub(crate) enum Printer {
    Standard(Standard<NoColor<OutputBuffer>>),
    Summary(Summary<NoColor<OutputBuffer>>),
    Snippets(Snippets),
}

impl Printer {
    pub(crate) fn new(
        q: &Query,
        with_filename: bool,
        max_columns: Option<u64>,
        control: &Control<'_>,
    ) -> Printer {
        let output = OutputBuffer::new(control.max_bytes, control.max_records, b'\n');
        if let Some(around) = q.snippet {
            return Printer::Snippets(Snippets { output, around });
        }
        let out = NoColor::new(output);
        if q.mode == Mode::Standard {
            return Printer::Standard(
                StandardBuilder::new()
                    .max_columns(max_columns)
                    .path(with_filename)
                    .per_match_one_line(true)
                    .separator_context(Some(b"--".to_vec()))
                    .separator_field_context(b"-".to_vec())
                    .separator_field_match(b":".to_vec())
                    .build(out),
            );
        }
        let kind = if q.mode == Mode::Count {
            SummaryKind::Count
        } else {
            SummaryKind::PathWithMatch
        };
        Printer::Summary(
            SummaryBuilder::new()
                .exclude_zero(true)
                .kind(kind)
                .path(with_filename)
                .separator_field(b":".to_vec())
                .build(out),
        )
    }

    /// One file's block of output and whether it matched.
    pub(crate) fn search(
        &mut self,
        matcher: &RegexMatcher,
        searcher: &mut Searcher,
        path: &Path,
        newest: Option<&crate::newest::Newest>,
        should_stop: impl Fn() -> bool,
    ) -> std::io::Result<(bool, Vec<u8>, bool)> {
        let mut reader = SearchReader::open(path, should_stop)?;
        let (status, matched) = match self {
            Printer::Snippets(p) => {
                let mut sink = p.sink(matcher, path);
                (
                    reader.search(matcher, searcher, &mut sink),
                    sink.has_match(),
                )
            }
            Printer::Standard(p) => {
                let mut sink = p.sink_with_path(matcher, path);
                (
                    reader.search(matcher, searcher, &mut sink),
                    sink.has_match(),
                )
            }
            Printer::Summary(p) => {
                let mut sink = p.sink_with_path(matcher, path);
                (
                    reader.search(matcher, searcher, &mut sink),
                    sink.has_match(),
                )
            }
        };
        let (bytes, clipped) = match self {
            Printer::Snippets(p) => p.output.take(),
            Printer::Standard(p) => p.get_mut().get_mut().take(),
            Printer::Summary(p) => p.get_mut().get_mut().take(),
        };
        if !clipped && !reader.stopped() {
            status?;
        }
        if matched && let Some(newest) = newest {
            newest.add(path, reader.modified());
            return Ok((true, Vec::new(), clipped));
        }
        // A leading context record can fill the buffer before the sink sees the match.
        Ok((matched || clipped, bytes, clipped))
    }
}
