//! The program is started while the one before is still closing. A person who
//! sees nothing presses the icon again and again, so a wait that is longer than
//! a moment has a window: at the place of the program, on its ground, with one
//! text until the end. It goes when the program has painted its own window, which
//! stands under it by then.
//!
//! It is a plain window of its own thread. The program itself cannot open one
//! yet: the web runtime has to start before it, and that waits for the profile.

mod picture;
mod place;
#[cfg(windows)]
mod stand;
#[cfg(windows)]
mod window;
#[cfg(windows)]
mod words;

pub(crate) use place::device;

#[cfg(not(windows))]
mod window {
    pub(super) fn run(_over: std::sync::mpsc::Receiver<()>) {}
    pub(super) fn tell(_what: super::Tell) {}
    pub(super) fn come_forward() {}
    pub(super) fn shown() -> bool {
        false
    }
}

use std::sync::{Mutex, PoisonError, mpsc};
use std::time::Duration;

/// A shorter wait is not announced.
const SILENT: Duration = Duration::from_millis(400);

pub(super) const TITLE: &str = "KaminADE is starting";
pub(super) const TEXT: &str = "It opens as soon as the previous window has finished closing.";

/// What the program tells the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Tell {
    /// The window of the program comes next.
    Opens,
    Over,
}

static WAITS: Mutex<Option<mpsc::Sender<()>>> = Mutex::new(None);

/// The program before still holds what this one needs.
pub(crate) fn begin() {
    let mut waits = WAITS.lock().unwrap_or_else(PoisonError::into_inner);
    if waits.is_some() {
        return;
    }
    let (tell, over) = mpsc::channel();
    let spawned = std::thread::Builder::new()
        .name("waiting-window".into())
        .spawn(move || {
            if lasts(&over, SILENT) {
                window::run(over);
            }
        });
    match spawned {
        Ok(_) => *waits = Some(tell),
        Err(error) => eprintln!("[launch] no waiting window: {error}"),
    }
}

/// The person has pressed the icon again.
pub(crate) fn again() {
    window::come_forward();
}

fn lasts(over: &mpsc::Receiver<()>, moment: Duration) -> bool {
    over.recv_timeout(moment) == Err(mpsc::RecvTimeoutError::Timeout)
}

/// There is nothing to wait for any more. A window that is on the screen stays
/// until the one of the program is there; one that is not does not come.
pub(crate) fn settled() {
    if !window::shown() {
        over();
    }
}

/// The window of the program comes now, black until it has painted. The waiting
/// one stays over it until then, and cannot call the start off any more.
pub(crate) fn opens() {
    if waited() {
        window::tell(Tell::Opens);
    }
}

/// The window of the program is open. The waiting one goes when the first
/// picture of it is on the screen, not when that is only painted.
pub(crate) fn opened(window: &gpui::Window) {
    if waited() {
        window.on_next_frame(|window, _| {
            if window.last_frame_visible() {
                over();
            } else {
                opened(window);
            }
        });
    }
}
fn waited() -> bool {
    WAITS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .is_some()
}
pub(crate) fn over() {
    let waits = (WAITS.lock().unwrap_or_else(PoisonError::into_inner)).take();
    if waits.is_some() {
        drop(waits);
        window::tell(Tell::Over);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_wait_that_lasts_is_shown() {
        let (tell, wait) = mpsc::channel();
        assert!(lasts(&wait, Duration::from_millis(1)));
        drop(tell);
        assert!(!lasts(&wait, Duration::from_secs(5)));
    }
}
