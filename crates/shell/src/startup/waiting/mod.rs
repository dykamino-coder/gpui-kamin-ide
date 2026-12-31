//! One wait from launch to the first visible frame. Acquiring the profile
//! changes the message, but the web runtime and the first draw can still
//! take time. The notice runs on its own thread through both.

#[cfg(windows)]
mod opening;
mod picture;
#[cfg(windows)]
pub(crate) use opening::Opening;
#[cfg(windows)]
mod stand;
#[cfg(windows)]
mod window;
#[cfg(windows)]
mod words;

#[cfg(windows)]
pub(crate) use window::focus_main;

#[cfg(not(windows))]
mod window {
    pub(super) fn run(_over: std::sync::mpsc::Receiver<()>) {}
    pub(super) fn tell(_what: super::Tell) {}
    pub(super) fn come_forward() {}
}

use std::sync::{Mutex, PoisonError, mpsc};
use std::time::Duration;

/// A shorter wait is not announced.
const SILENT: Duration = Duration::from_millis(400);

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Stage {
    Waiting,
    Legacy,
    Starting,
}

// Serialize cancellation with taking responsibility for the profile. Never
// hold this across a disk operation, including the first save warning.
static STAGE: Mutex<Stage> = Mutex::new(Stage::Waiting);

pub(crate) fn show(stage: Stage) {
    let mut current = STAGE.lock().unwrap_or_else(PoisonError::into_inner);
    if *current != stage {
        *current = stage;
        window::tell(Tell::Changed);
    }
}

impl Stage {
    fn words(self) -> (&'static str, &'static str) {
        match self {
            Self::Legacy => (
                "An older KaminADE may be using this profile",
                "Close the older program to continue.",
            ),
            Self::Waiting => (
                "Waiting for this profile",
                "Cannot open safely yet. Waiting for exclusive access.",
            ),
            Self::Starting => (
                "Starting KaminADE",
                "Startup continues if you close this window.",
            ),
        }
    }

    fn can_cancel(self) -> bool {
        self != Self::Starting
    }
}

/// What the program tells the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Tell {
    Changed,
    Over,
}

static WAITS: Mutex<Option<mpsc::Sender<()>>> = Mutex::new(None);

pub(crate) fn begin() {
    // A non-activating debug launch must not take focus through the notice.
    if !cfg!(windows) || !super::focus() {
        return;
    }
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

#[cfg(windows)]
pub(crate) fn opened(first: gpui_windows::FirstFrame, opening: Opening, cx: &gpui::AsyncApp) {
    cx.spawn(async move |cx| {
        let focus = super::focus();
        until_visible(
            || opening.reveal(&first, focus),
            |delay| cx.background_executor().timer(delay),
        )
        .await;
        over();
    })
    .detach();
}

/// A timeout cannot confirm a picture. Keep the independent notice through
/// a blocked draw or a failed reveal and retry at a lower rate.
#[cfg(any(windows, test))]
async fn until_visible<F: Future<Output = ()>>(
    mut reveal: impl FnMut() -> bool,
    wait: impl Fn(Duration) -> F,
) {
    let mut delay = Duration::from_millis(8);
    let mut elapsed = Duration::ZERO;
    while !reveal() {
        wait(delay).await;
        elapsed += delay;
        if elapsed >= SILENT {
            delay = (delay * 2).min(Duration::from_millis(250));
        }
    }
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
    fn a_quick_first_picture_does_not_wait_for_the_notice() {
        for ready in [Duration::ZERO, Duration::from_millis(170)] {
            let elapsed = std::cell::Cell::new(Duration::ZERO);
            smol::block_on(until_visible(
                || elapsed.get() >= ready,
                |delay| {
                    elapsed.set(elapsed.get() + delay);
                    std::future::ready(())
                },
            ));
            assert!(elapsed.get() < ready + Duration::from_millis(8));
        }
    }

    #[test]
    fn the_notice_outlasts_a_slow_draw_and_a_failed_reveal() {
        let elapsed = std::cell::Cell::new(Duration::ZERO);
        let mut failed_once = false;
        smol::block_on(until_visible(
            || {
                elapsed.get() >= Duration::from_secs(10)
                    && std::mem::replace(&mut failed_once, true)
            },
            |delay| {
                assert!(delay <= Duration::from_millis(250));
                elapsed.set(elapsed.get() + delay);
                std::future::ready(())
            },
        ));
        assert!(failed_once && elapsed.get() >= Duration::from_millis(10_250));
    }

    #[test]
    fn closing_the_notice_only_cancels_a_wait() {
        assert!(Stage::Legacy.words().0.contains("older"));
        assert!(Stage::Legacy.words().1.contains("Close"));
        assert!(Stage::Legacy.can_cancel());
        assert!(!Stage::Waiting.words().0.contains("older"));
        assert!(Stage::Waiting.can_cancel());
        assert!(Stage::Starting.words().0.contains("Starting"));
        assert!(!Stage::Starting.can_cancel());
    }

    #[test]
    fn only_a_wait_that_lasts_is_shown() {
        let (tell, wait) = mpsc::channel();
        assert!(lasts(&wait, Duration::from_millis(1)));
        drop(tell);
        assert!(!lasts(&wait, Duration::from_secs(5)));
    }
}
