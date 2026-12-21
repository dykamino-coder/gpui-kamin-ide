//! Checks the request between chunks, even if the file contains no matches.
use encoding_rs_io::DecodeReaderBytesBuilder;
use grep_regex::RegexMatcher;
use grep_searcher::{Searcher, Sink};
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

// Win32 can interpret a literal filename such as "nul" as a DOS device.
// Resolve just its parent to get a verbatim path. Keep the walker's original
// path for glob matching, diagnostics and output.
#[cfg(windows)]
fn open_file(path: &Path) -> io::Result<File> {
    if let Some(name) = path.file_name()
        && is_device_name(name.as_encoded_bytes())
    {
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        return File::open(parent.canonicalize()?.join(name));
    }
    File::open(path)
}

#[cfg(windows)]
fn is_device_name(name: &[u8]) -> bool {
    let stem = name
        .split(|&c| c == b'.')
        .next()
        .unwrap_or_default()
        .trim_ascii_end();
    if stem.eq_ignore_ascii_case(b"NUL")
        || stem.eq_ignore_ascii_case(b"CON")
        || stem.eq_ignore_ascii_case(b"AUX")
        || stem.eq_ignore_ascii_case(b"PRN")
        || stem.eq_ignore_ascii_case(b"CONIN$")
        || stem.eq_ignore_ascii_case(b"CONOUT$")
    {
        return true;
    }
    // Win32 also recognizes superscript 1, 2 and 3 as port numbers.
    matches!(stem, [a, b, c, tail @ ..]
        if ([*a, *b, *c].eq_ignore_ascii_case(b"COM") || [*a, *b, *c].eq_ignore_ascii_case(b"LPT"))
            && matches!(tail, [b'0'..=b'9'] | [0xc2, 0xb9 | 0xb2 | 0xb3]))
}

const CHUNK: usize = 64 * 1024;

pub(crate) struct SearchReader<F> {
    input: File,
    should_stop: F,
    stopped: bool,
}

impl<F> SearchReader<F> {
    pub(crate) fn open(path: &Path, should_stop: F) -> io::Result<Self> {
        #[cfg(windows)]
        let input = open_file(path)?;
        #[cfg(not(windows))]
        let input = File::open(path)?;
        Ok(Self {
            input,
            should_stop,
            stopped: false,
        })
    }

    pub(crate) fn modified(&self) -> std::time::SystemTime {
        self.input
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(std::time::UNIX_EPOCH)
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
            // ripgrep searches a named file as a slice. Its streaming path can
            // turn a leading NUL into a line break and miss a binary match.
            // Keep directory walks and large files streaming and cancellable.
            if searcher.binary_detection().convert_byte().is_some()
                && let Ok(meta) = self.input.metadata()
                && meta.is_file()
                && meta.len() <= CHUNK as u64
            {
                let mut bytes =
                    Vec::with_capacity(usize::try_from(meta.len()).unwrap_or(CHUNK) + 1);
                self.by_ref()
                    .take(CHUNK as u64 + 1)
                    .read_to_end(&mut bytes)?;
                if bytes.len() <= CHUNK {
                    return searcher.search_slice(matcher, &bytes, sink);
                }
                // The file grew after metadata(). Replay the prefix exactly once.
                return searcher.search_reader(matcher, bytes.as_slice().chain(self), sink);
            }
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
        let len = buf.len().min(CHUNK);
        self.input.read(&mut buf[..len])
    }
}
