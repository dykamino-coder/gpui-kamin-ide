//! `kamin-search --watch`: tells a host process what changed in the folders it
//! asks about, inside a project of any size.
//!
//! Windows does not rename or delete a folder while a folder inside it is held
//! open, and a watch holds what it watches. So the watch lies on the project
//! itself, which stays free, and hears every file a build writes. Node spends
//! its main thread on each of them; here most are dropped after a comparison.
//!
//! Protocol: one JSON object per line on stdin and stdout.
//! - watch `{"watch":1,"root":"C:\\p","names":[".claude\\skills"],"skip":["node_modules"]}`:
//!   `names` are paths in `root` ("" is all of it). Not reported is what lies in a folder of
//!   `skip`, of `skipAnyCase`, or whose name begins with one of `skipStart` in any case.
//!   The same id again replaces all this and keeps the watch;
//! - `{"unwatch":1}`;
//! - answer `{"watch":1,"event":"ready"}` once nothing can be missed, or `"failed"` with `"why"`;
//! - then `"changed"`, or `"lost"` when the system dropped events: anything may have changed;
//! - with `"list":true` in the request `{"watch":1,"event":"changed","kinds":"rc","paths":["a","b"]}`
//!   instead: for each path in the root `r` when it came, went or was renamed and `c` when
//!   something in it changed, in the order of the system. A path is not repeated for a change
//!   that follows another event of it in the same answer.
//!
//! No timer runs: an idle watch costs nothing. The process ends with its stdin.

mod filter;
#[cfg(windows)]
mod follow;
#[cfg(windows)]
mod names;
#[cfg(windows)]
mod reader;

use filter::{Filter, Wanted};
use serde::Deserialize;
use std::collections::HashMap;
use std::io::{BufRead as _, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

#[derive(Deserialize)]
struct Command {
    watch: Option<u64>,
    unwatch: Option<u64>,
    #[serde(default)]
    root: PathBuf,
    #[serde(flatten)]
    wanted: Wanted,
}

/// What a watch tells the host.
#[derive(Clone, Copy)]
pub enum Event<'a> {
    Ready,
    Changed,
    /// The same with every path and whether it `moved`.
    Paths(&'a [(String, bool)]),
    Lost,
    /// The watch is over.
    Failed(&'a str),
}

fn say(id: u64, event: Event<'_>) {
    let line = match event {
        Event::Ready => serde_json::json!({ "watch": id, "event": "ready" }),
        Event::Changed => serde_json::json!({ "watch": id, "event": "changed" }),
        Event::Paths(list) => serde_json::json!({
            "watch": id,
            "event": "changed",
            "kinds": list.iter().map(|(_, moved)| if *moved { 'r' } else { 'c' }).collect::<String>(),
            "paths": list.iter().map(|(path, _)| path).collect::<Vec<_>>(),
        }),
        Event::Lost => serde_json::json!({ "watch": id, "event": "lost" }),
        Event::Failed(why) => serde_json::json!({ "watch": id, "event": "failed", "why": why }),
    };
    let mut out = std::io::stdout().lock();
    // A closed pipe is a host that is gone: stdin ends the process.
    let _ = writeln!(out, "{line}").and_then(|()| out.flush());
}

struct Watch {
    root: PathBuf,
    filter: Arc<Mutex<Filter>>,
    /// Ends the watch when dropped.
    #[cfg(windows)]
    _thread: follow::Thread,
}

#[cfg(windows)]
fn open(id: u64, root: &Path, filter: Filter) -> Result<Watch, String> {
    let filter = Arc::new(Mutex::new(filter));
    let thread = follow::start(root.to_owned(), filter.clone(), move |event| say(id, event))?;
    Ok(Watch {
        root: root.to_owned(),
        filter,
        _thread: thread,
    })
}

#[cfg(not(windows))]
fn open(_: u64, _: &Path, _: Filter) -> Result<Watch, String> {
    Err("only on Windows".into())
}

pub fn serve() {
    let mut watches = HashMap::<u64, Watch>::new();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(command) = serde_json::from_str::<Command>(&line) else {
            continue;
        };
        if let Some(id) = command.unwatch {
            watches.remove(&id);
        }
        let Some(id) = command.watch else { continue };
        let filter = Filter::new(&command.wanted);
        if let Some(watch) = watches.get(&id).filter(|w| w.root == command.root)
            && let Ok(mut current) = watch.filter.lock()
        {
            *current = filter;
            say(id, Event::Ready);
            continue;
        }
        watches.remove(&id);
        match open(id, &command.root, filter) {
            Ok(watch) => {
                watches.insert(id, watch);
            }
            Err(why) => say(id, Event::Failed(&why)),
        }
    }
    // stdin closed: the host is gone.
}
