//! The matching lines for a list of results: a JSON object a line, with the
//! text around the first match only. A minified file is one line of megabytes.
use crate::output::OutputBuffer;
use grep_matcher::Matcher as _;
use grep_regex::RegexMatcher;
use grep_searcher::{Searcher, Sink, SinkMatch};
use std::io::{self, Write as _};
use std::path::Path;

/// UTF-8 needs at most this many bytes for a character.
const CHAR_BYTES: usize = 4;

pub(crate) struct Snippets {
    pub(crate) output: OutputBuffer,
    /// Characters kept before and after the match.
    pub(crate) around: (usize, usize),
}

impl Snippets {
    pub(crate) fn sink<'a>(
        &'a mut self,
        matcher: &'a RegexMatcher,
        path: &'a Path,
    ) -> SnippetSink<'a> {
        SnippetSink {
            to: self,
            matcher,
            path,
            matched: false,
        }
    }
}

pub(crate) struct SnippetSink<'a> {
    to: &'a mut Snippets,
    matcher: &'a RegexMatcher,
    path: &'a Path,
    matched: bool,
}

impl SnippetSink<'_> {
    pub(crate) fn has_match(&self) -> bool {
        self.matched
    }
}

impl Sink for SnippetSink<'_> {
    type Error = io::Error;

    fn matched(&mut self, _: &Searcher, found: &SinkMatch<'_>) -> io::Result<bool> {
        let line = found.bytes();
        let line = line.strip_suffix(b"\n").unwrap_or(line);
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        let Some(at) = self.matcher.find(line).map_err(io::Error::other)? else {
            return Ok(true);
        };
        self.matched = true;
        let (before, after) = self.to.around;
        let head = tail_chars(&line[..at.start()], before);
        let hit = String::from_utf8_lossy(&line[at.start()..at.end()]);
        let rest = &line[at.end()..];
        let rest = String::from_utf8_lossy(&rest[..rest.len().min(after * CHAR_BYTES)]);
        let start = head.encode_utf16().count();
        let mut text = head;
        text.push_str(&hit);
        text.extend(rest.chars().take(after));
        let mut record = serde_json::to_vec(&serde_json::json!({
            "path": self.path.to_string_lossy(),
            "line": found.line_number(),
            "start": start,
            "end": start + hit.encode_utf16().count(),
            "text": text,
        }))?;
        record.push(b'\n');
        self.to.output.write_all(&record)?;
        Ok(true)
    }
}

/// The last `count` characters of `bytes`, read from its end only.
fn tail_chars(bytes: &[u8], count: usize) -> String {
    let mut from = bytes.len().saturating_sub(count * CHAR_BYTES);
    // Continuation bytes of a character that began earlier.
    while from > 0 && bytes.get(from).is_some_and(|b| b & 0xC0 == 0x80) {
        from += 1;
    }
    let text = String::from_utf8_lossy(&bytes[from..]);
    let skip = text.chars().count().saturating_sub(count);
    text.chars().skip(skip).collect()
}
