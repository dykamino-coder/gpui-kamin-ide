//! Search files concurrently, but apply the output limits in walk order.
//! Each reader owns one result slot. A slow first file cannot make later
//! matches accumulate without bound, or change the prefix of a larger page.

use super::files::{File, Files, list};
use super::{Shared, haystack};
use crate::args::Query;
use crate::config::{matcher, searcher, threads};
use crate::output::{OutputBuffer, Printer};
use grep_searcher::BinaryDetection;
use ignore::WalkBuilder;
use std::collections::VecDeque;
use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::sync_channel;

/// Files given to a reader at once: handing over each alone costs more than reading it.
const BATCH: usize = 32;
/// The tree is listed when this many files were not enough.
const LIST_AFTER: usize = 400;
/// A reader with this much output waits until it is taken.
const PENDING_BYTES: usize = 256 * 1024;

type Found = (PathBuf, io::Result<(bool, Vec<u8>, bool)>);
/// Results in order, and whether they end the batch.
type Answer = (Vec<Found>, bool);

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
    let unordered = walker.clone();
    walker.sort_by_file_name(|a, b| a.cmp(b));
    let walk = walker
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
    let readers_most = threads(q).clamp(1, 12);
    let over = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let (listed, list_here) = sync_channel(1);
        let mut files = Files::new(walk, list_here);
        // Several roots are searched in the order they were given.
        let mut listed = (readers_most > 1 && q.paths.len() == 1).then_some(listed);
        let (unordered, over) = (&unordered, &over);
        let mut next = move || {
            // Most searches for a common word end before.
            if files.walked() >= LIST_AFTER
                && let Some(listed) = listed.take()
            {
                scope.spawn(move || list(unordered, shared, over, &listed));
            }
            files.next(BATCH)
        };
        let mut readers = VecDeque::new();
        for _ in 0..readers_most {
            let batch = next();
            if batch.is_empty() {
                break;
            }
            let (submit, jobs) = sync_channel::<Vec<File>>(1);
            let (send, results) = sync_channel::<Answer>(0);
            let mut searcher = base.clone();
            scope.spawn(move || {
                let mut printer = Printer::new(q, with_filename, max_columns, shared.control);
                for batch in jobs {
                    let (mut found, mut bytes) = (Vec::with_capacity(batch.len()), 0);
                    for (path, explicit) in batch {
                        if shared.stop() {
                            return;
                        }
                        searcher.set_binary_detection(if explicit {
                            BinaryDetection::convert(b'\x00')
                        } else {
                            BinaryDetection::quit(b'\x00')
                        });
                        let result =
                            printer.search(matcher, &mut searcher, &path, None, || shared.stop());
                        bytes += result.as_ref().map_or(0, |(_, block, _)| block.len());
                        found.push((path, result));
                        if bytes >= PENDING_BYTES {
                            bytes = 0;
                            if send.send((std::mem::take(&mut found), false)).is_err() {
                                return;
                            }
                        }
                    }
                    if send.send((found, true)).is_err() {
                        return;
                    }
                }
            });
            if submit.send(batch).is_ok() {
                readers.push_back((submit, results));
            }
        }
        'search: while let Some((submit, results)) = readers.pop_front() {
            loop {
                let Ok((found, ended)) = results.recv() else {
                    break 'search;
                };
                for (path, result) in found {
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
                                break 'search;
                            }
                        }
                        Err(err) => shared.message(format!("{}: {}", path.display(), err), true),
                    }
                }
                if ended {
                    break;
                }
            }
            let batch = next();
            if !batch.is_empty() {
                if submit.send(batch).is_err() {
                    break;
                }
                readers.push_back((submit, results));
            }
        }
        over.store(true, Ordering::Relaxed);
    });
    Ok(())
}
