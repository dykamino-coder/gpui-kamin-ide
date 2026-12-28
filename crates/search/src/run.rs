//! Executes a query in parallel and returns the collected file blocks in path order.
mod files;
mod ordered;
use crate::args::{Mode, Query};
use crate::config::{matcher, searcher, walk_builder};
use crate::output::{OutputBuffer, Printer, SharedBuf};
use grep_printer::PathPrinterBuilder;
use grep_searcher::BinaryDetection;
use ignore::{DirEntry, WalkState};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Instant;
use termcolor::NoColor;

/// Limits and cancellation of one request.
pub struct Control<'a> {
    pub progress: Option<crate::progress::Progress>,
    pub cancelled: &'a AtomicBool,
    pub deadline: Option<Instant>,
    /// Output bytes kept; past it the search stops and reports `truncated`.
    pub max_bytes: usize,
    /// Output records (lines, or paths with `--null`) kept; 0 = no limit.
    pub max_records: usize,
}

impl Control<'_> {
    fn expired(&self) -> bool {
        self.deadline
            .is_some_and(|deadline| Instant::now() >= deadline)
    }
}

/// What ripgrep would have printed and its exit code.
#[derive(Debug, Default)]
pub struct Outcome {
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub code: i32,
    pub truncated: bool,
    pub timed_out: bool,
    pub cancelled: bool,
}

/// Shared state of the workers.
struct Shared<'a> {
    control: &'a Control<'a>,
    blocks: Mutex<Vec<(PathBuf, Vec<u8>)>>,
    stderr: Mutex<String>,
    bytes: AtomicUsize,
    records: AtomicUsize,
    matched: AtomicBool,
    errored: AtomicBool,
    truncated: AtomicBool,
    terminator: u8,
}

impl Shared<'_> {
    fn message(&self, text: String, error: bool) {
        if error {
            self.errored.store(true, Ordering::SeqCst);
        }
        if let Ok(mut e) = self.stderr.lock()
            && e.len() < 64 * 1024
        {
            e.push_str(&text);
            e.push('\n');
        }
    }

    /// Whether the walk must stop now.
    fn stop(&self) -> bool {
        crate::progress::visit(&self.control.progress);
        self.control.cancelled.load(Ordering::SeqCst)
            || self.control.expired()
            || self.truncated.load(Ordering::SeqCst)
    }

    fn keep(&self, path: &Path, block: Vec<u8>) {
        if block.is_empty() {
            return;
        }
        let total = self.bytes.fetch_add(block.len(), Ordering::SeqCst) + block.len();
        let lines = block.iter().filter(|&&b| b == self.terminator).count();
        let records = self.records.fetch_add(lines, Ordering::SeqCst) + lines;
        if total > self.control.max_bytes
            || (self.control.max_records > 0 && records > self.control.max_records)
        {
            self.truncated.store(true, Ordering::SeqCst);
        }
        if let Ok(mut b) = self.blocks.lock() {
            b.push((path.to_path_buf(), block));
        }
    }
}

/// The entry is searched as ripgrep's haystack filter decides: an explicit
/// non-directory, or a file found by the walk.
fn haystack(dent: &DirEntry, shared: &Shared<'_>) -> Option<bool> {
    if let Some(err) = dent.error() {
        // ripgrep's ignore messages (a partial ignore file) do not count as errors.
        shared.message(err.to_string(), false);
    }
    let is_dir = dent.file_type().is_some_and(|ft| ft.is_dir())
        || (dent.path_is_symlink() && dent.path().is_dir());
    if dent.depth() == 0 && !is_dir {
        return Some(true);
    }
    dent.file_type()
        .is_some_and(|ft| ft.is_file())
        .then_some(false)
}

/// Runs `q` with the working directory `cwd`; Err means "let ripgrep run".
pub fn run(q: &Query, cwd: &Path, control: &Control<'_>) -> Result<Outcome, String> {
    let walker = walk_builder(q, cwd)?;
    let shared = Shared {
        control,
        blocks: Mutex::new(Vec::new()),
        stderr: Mutex::new(String::new()),
        bytes: AtomicUsize::new(0),
        records: AtomicUsize::new(0),
        matched: AtomicBool::new(false),
        errored: AtomicBool::new(false),
        truncated: AtomicBool::new(false),
        terminator: if q.mode == Mode::Files && q.null {
            b'\0'
        } else {
            b'\n'
        },
    };
    let with_filename = q.paths.len() != 1 || q.paths[0].is_dir();
    let newest = q.newest.map(crate::newest::Newest::new);
    let mut file_separator: Option<Vec<u8>> = None;
    let mut output = OutputBuffer::new(control.max_bytes, control.max_records, shared.terminator);
    if q.sort_path {
        ordered::collect(q, walker, &shared, &mut output, with_filename)?;
    } else if q.mode == Mode::Files {
        let mut printer = PathPrinterBuilder::new();
        printer.terminator(if q.null { b'\0' } else { b'\n' });
        let printer = &printer;
        let shared = &shared;
        walker.build_parallel().run(|| {
            // One printer per thread: building one sets up its hyperlink
            // environment, which costs more than printing a path.
            let buf = SharedBuf::default();
            let mut p = printer.build(NoColor::new(buf.clone()));
            Box::new(move |result| {
                if shared.stop() {
                    return WalkState::Quit;
                }
                let dent = match result {
                    Ok(d) => d,
                    Err(err) => {
                        shared.message(err.to_string(), true);
                        return WalkState::Continue;
                    }
                };
                if haystack(&dent, shared).is_none() {
                    return WalkState::Continue;
                }
                shared.matched.store(true, Ordering::SeqCst);
                if let Err(err) = p.write(dent.path()) {
                    shared.message(err.to_string(), true);
                }
                shared.keep(dent.path(), buf.take());
                WalkState::Continue
            })
        });
    } else {
        let matcher = matcher(q)?;
        let max_columns = q.max_columns.filter(|&n| n > 0);
        if q.mode == Mode::Standard && (q.before_context > 0 || q.after_context > 0) {
            file_separator = Some(b"--".to_vec());
        }
        let newest = newest.as_ref();
        let base = searcher(q, &matcher);
        let (matcher, base, shared) = (&matcher, &base, &shared);
        walker.build_parallel().run(|| {
            let mut searcher = base.clone();
            let mut printer = Printer::new(q, with_filename, max_columns, control);
            Box::new(move |result| {
                if shared.stop() {
                    return WalkState::Quit;
                }
                let dent = match result {
                    Ok(d) => d,
                    Err(err) => {
                        shared.message(err.to_string(), true);
                        return WalkState::Continue;
                    }
                };
                let Some(explicit) = haystack(&dent, shared) else {
                    return WalkState::Continue;
                };
                searcher.set_binary_detection(if explicit {
                    BinaryDetection::convert(b'\x00')
                } else {
                    BinaryDetection::quit(b'\x00')
                });
                let path = dent.path();
                let found = printer.search(matcher, &mut searcher, path, newest, || shared.stop());
                match found {
                    Ok((matched, block, truncated)) => {
                        if truncated {
                            shared.truncated.store(true, Ordering::SeqCst);
                        }
                        if matched {
                            shared.matched.store(true, Ordering::SeqCst);
                        }
                        shared.keep(path, block);
                    }
                    Err(err) => shared.message(format!("{}: {}", path.display(), err), true),
                }
                WalkState::Continue
            })
        });
    }
    if let Some(newest) = newest {
        newest.write(&mut output);
    }
    output.append_blocks(
        shared.blocks.into_inner().unwrap_or_default(),
        file_separator,
    );
    let (stdout, clipped) = output.take();
    let truncated = clipped || shared.truncated.load(Ordering::SeqCst);
    let matched = shared.matched.load(Ordering::SeqCst);
    let errored = shared.errored.load(Ordering::SeqCst);
    Ok(Outcome {
        stdout,
        stderr: shared.stderr.into_inner().unwrap_or_default(),
        code: if matched && !errored {
            0
        } else if errored {
            2
        } else {
            1
        },
        truncated,
        timed_out: control.expired(),
        cancelled: control.cancelled.load(Ordering::SeqCst),
    })
}

#[cfg(test)]
#[path = "run_tests.rs"]
mod tests;

#[cfg(test)]
mod binary_tests;

#[cfg(test)]
mod ordered_tests;

#[cfg(test)]
mod snippet_tests;
