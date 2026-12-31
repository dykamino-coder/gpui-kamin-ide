//! The program is started while the one before is still closing. A person who
//! sees nothing presses the icon again and again, so a wait that is longer than
//! a moment has a window. Before ownership it uses the default appearance and
//! needs no profile reads. It goes when the program has painted its own window.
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

use std::sync::atomic::{AtomicBool, Ordering};

static LEGACY: AtomicBool = AtomicBool::new(false);

pub(crate) fn legacy(old: bool) {
    if LEGACY.swap(old, Ordering::Relaxed) != old {
        window::tell(Tell::Changed);
    }
}

fn words(old: bool) -> (&'static str, &'static str) {
    if old {
        (
            "An older KaminADE may be using this profile",
            "Close the older program to continue.",
        )
    } else {
        (
            "Waiting for this profile",
            "Cannot open safely yet. Waiting for exclusive access.",
        )
    }
}

/// What the program tells the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Tell {
    #[cfg(windows)]
    Opened,
    Changed,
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

/// A waiting window has default bounds until we own the profile. Raising
/// it over the new window would leave parts of the empty surface exposed.
#[cfg(windows)]
pub(crate) fn opens() -> Option<gpui_windows::FirstFrame> {
    if !window::shown() {
        return None;
    }
    window::tell(Tell::Opened);
    Some(gpui_windows::FirstFrame::defer())
}

#[cfg(windows)]
pub(crate) fn opened(first: gpui_windows::FirstFrame, cx: &gpui::AsyncApp) {
    cx.spawn(async move |cx| {
        // A lost device must not leave the window invisible.
        let started = std::time::Instant::now();
        while !first.ready() && started.elapsed() < Duration::from_secs(4) {
            cx.background_executor()
                .timer(Duration::from_millis(8))
                .await;
        }
        drop(first);
        over();
    })
    .detach();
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
    fn an_old_listener_explains_what_to_close() {
        assert!(words(true).0.contains("older"));
        assert!(words(true).1.contains("Close"));
        assert!(!words(false).0.contains("older"));
    }

    #[test]
    fn only_a_wait_that_lasts_is_shown() {
        let (tell, wait) = mpsc::channel();
        assert!(lasts(&wait, Duration::from_millis(1)));
        drop(tell);
        assert!(!lasts(&wait, Duration::from_secs(5)));
    }
}
