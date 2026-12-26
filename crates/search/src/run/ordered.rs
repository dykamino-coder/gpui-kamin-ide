//! Search files concurrently, but apply the output limits in walk order.
//! Each reader owns one result slot. A slow first file cannot make later
//! matches accumulate without bound, or change the prefix of a larger page.

use super::{Shared, haystack};
use crate::args::Query;
use crate::config::{matcher, searcher, threads};
use crate::output::{OutputBuffer, Printer};
use grep_searcher::BinaryDetection;
use ignore::WalkBuilder;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::mpsc::sync_channel;

pub(super) fn collect(
    q: &Query,
    mut walker: WalkBuilder,
    shared: &Shared<'_>,
    output: &mut OutputBuffer,
    with_filename: bool,
) -> Result<(), String> {
    let matcher = matcher(q)?;
    let base = searcher(q, &matcher);
    let max_columns = q.max_columns.filter(|&n| n > 0);
    walker.sort_by_file_name(|a, b| a.cmp(b));
    let mut files =
        walker
            .build()
            .take_while(|_| !shared.stop())
            .filter_map(|result| match result {
                Ok(dent) => haystack(&dent, shared).map(|explicit| (dent.into_path(), explicit)),
                Err(err) => {
                    shared.message(err.to_string(), true);
                    None
                }
            });

    let separator =
        q.mode == crate::args::Mode::Standard && (q.before_context > 0 || q.after_context > 0);
    let matcher = &matcher;
    std::thread::scope(|scope| {
        let mut readers = VecDeque::new();
        for file in files.by_ref().take(threads(q).clamp(1, 12)) {
            let (submit, jobs) = sync_channel::<(PathBuf, bool)>(1);
            let (send, results) = sync_channel(0);
            let mut searcher = base.clone();
            scope.spawn(move || {
                let mut printer = Printer::new(q, with_filename, max_columns, shared.control);
                for (path, explicit) in jobs {
                    if shared.stop() {
                        break;
                    }
                    searcher.set_binary_detection(if explicit {
                        BinaryDetection::convert(b'\x00')
                    } else {
                        BinaryDetection::quit(b'\x00')
                    });
                    let result =
                        printer.search(matcher, &mut searcher, &path, None, || shared.stop());
                    if send.send((path, result)).is_err() {
                        break;
                    }
                }
            });
            if submit.send(file).is_ok() {
                readers.push_back((submit, results));
            }
        }
        while let Some((submit, results)) = readers.pop_front() {
            let Ok((path, result)) = results.recv() else {
                break;
            };
            match result {
                Ok((matched, block, clipped)) => {
                    if matched {
                        shared.matched.store(true, Ordering::Relaxed)
                    }
                    if separator && !block.is_empty() && !output.is_empty() {
                        output.append(b"--\n");
                    }
                    if !output.append_block(block) || clipped {
                        shared.truncated.store(true, Ordering::Relaxed);
                        break;
                    }
                }
                Err(err) => shared.message(format!("{}: {}", path.display(), err), true),
            }
            if let Some(file) = files.next() {
                if submit.send(file).is_err() {
                    break;
                }
                readers.push_back((submit, results));
            }
        }
    });
    Ok(())
}
