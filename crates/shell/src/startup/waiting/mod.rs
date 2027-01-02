//! From the launch to the chat in front of the person: one picture, a ring of
//! light. It has a window of its own until the program has drawn, and then goes
//! to the panel where the chat is to come. A wait for the profile is said in it.
//! The first window runs on its own thread.

#[cfg(windows)]
mod cover;
#[cfg(windows)]
mod front;
#[cfg(windows)]
mod heard;
#[cfg(windows)]
mod kept;
#[cfg(windows)]
mod opening;
#[cfg(windows)]
mod place;
#[cfg(windows)]
mod ring;
#[cfg(windows)]
pub(crate) use opening::Opening;
#[cfg(windows)]
mod scene;
#[cfg(windows)]
mod stand;
#[cfg(windows)]
mod window;

#[cfg(windows)]
pub(crate) use front::focus_main;
#[cfg(windows)]
pub(crate) use heard::{chat_is_there, listener, stands_for};

#[cfg(not(windows))]
pub(crate) fn chat_is_there() {}
#[cfg(not(windows))]
pub(crate) fn stands_for(_view: &str) -> bool {
    false
}
#[cfg(not(windows))]
pub(crate) fn listener() -> Option<gpui::Empty> {
    None
}

#[cfg(not(windows))]
mod window {
    pub(super) fn run(_wait: impl FnOnce() -> bool, _over: impl Fn() -> bool) {}
    pub(super) fn tell(_what: super::Tell) {}
}

#[cfg(not(windows))]
mod front {
    pub(super) fn come_forward() {}
}

use std::sync::{Mutex, PoisonError, mpsc};
use std::time::Duration;

/// A shorter wait for the profile is not announced: the launch may go to a
/// program that runs already.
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
        if stage == Stage::Starting
            && let Some(waits) = &*WAITS.lock().unwrap_or_else(PoisonError::into_inner)
        {
            let _ = waits.send(());
        }
    }
}

impl Stage {
    /// Nothing but the name while the program starts, unless that takes `long`.
    fn words(self, long: bool) -> Option<(&'static str, &'static str)> {
        match self {
            Self::Legacy => Some((
                "An older KaminADE\nmay be using this profile",
                "Close the older program\nto continue.",
            )),
            Self::Waiting => Some((
                "Waiting for this profile",
                "Cannot open safely yet.\nWaiting for exclusive access.",
            )),
            Self::Starting => long.then_some((
                "Starting KaminADE",
                "Startup continues if you\nclose this window.",
            )),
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
            let ended = || over.try_recv() == Err(mpsc::TryRecvError::Disconnected);
            window::run(|| lasts(&over, SILENT), ended);
        });
    match spawned {
        Ok(_) => *waits = Some(tell),
        Err(error) => eprintln!("[launch] no waiting window: {error}"),
    }
}

/// The person has pressed the icon again.
pub(crate) fn again() {
    front::come_forward();
}

/// The program starts here, or the wait for that lasts.
fn lasts(over: &mpsc::Receiver<()>, moment: Duration) -> bool {
    over.recv_timeout(moment) != Err(mpsc::RecvTimeoutError::Disconnected)
}

/// Windows can be told to move nothing, and over a remote desktop every frame
/// goes through the network.
#[cfg(windows)]
fn moves() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::*;
    let mut on = windows::core::BOOL::from(true);
    // SAFETY: Windows writes one BOOL.
    let _ = unsafe {
        SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION,
            0,
            Some(std::ptr::from_mut(&mut on).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    };
    on.as_bool() && !crate::win_integration::reduce_motion()
}

#[cfg(windows)]
pub(crate) fn opened(
    first: gpui_windows::FirstFrame,
    opening: Opening,
    root: Option<gpui::Entity<crate::root::RootView>>,
    cx: &gpui::AsyncApp,
) {
    let cover = cover::Cover::lay(&first);
    cx.spawn(async move |cx| {
        let focus = super::focus();
        until_visible(
            || cover.as_ref().is_none_or(|it| it.on_screen()) && opening.reveal(&first, focus),
            |delay| cx.background_executor().timer(delay),
        )
        .await;
        over();
        let Some(root) = root else { return };
        if let Some(cover) = cover {
            cover.go(first, root, cx).await;
        } else if heard::UP.swap(false, std::sync::atomic::Ordering::Relaxed) {
            // There is no ring over the window: the panel has its own sign.
            root.update(cx, |_, cx| cx.notify());
        }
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
        let words = |stage: Stage| stage.words(true).unwrap();
        assert!(words(Stage::Legacy).0.contains("older"));
        assert!(words(Stage::Legacy).1.contains("Close"));
        assert!(Stage::Legacy.can_cancel());
        assert!(!words(Stage::Waiting).0.contains("older"));
        assert!(Stage::Waiting.can_cancel());
        assert!(words(Stage::Starting).0.contains("Starting"));
        assert!(
            Stage::Starting.words(false).is_none(),
            "a usual start has only the name"
        );
        assert!(!Stage::Starting.can_cancel());
    }

    #[test]
    fn only_a_wait_that_lasts_is_shown() {
        let (tell, wait) = mpsc::channel();
        assert!(lasts(&wait, Duration::from_millis(1)));
        tell.send(()).unwrap();
        assert!(
            lasts(&wait, Duration::from_secs(5)),
            "the program starts here"
        );
        drop(tell);
        assert!(!lasts(&wait, Duration::from_secs(5)));
    }
}
