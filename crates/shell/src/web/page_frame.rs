//! Page frames shown without a window draw.
//!
//! A web view paints its page as a sprite of one atlas tile per view
//! (`shared_texture.rs`). A new page frame of the same size changes only the
//! pixels behind that tile: copying it into the view's own texture and
//! reporting the repainted rectangle is enough, and the window presents its
//! last scene again (`Window::request_present`), redrawing only that
//! rectangle. The root view is not notified, so nothing is laid out or painted.
//!
//! Chromium does the same for an embedded surface: a child compositor frame
//! of the same `SurfaceId` reaches the display compositor directly, and the
//! embedding layer tree commits only when the surface id (its size) changes
//! (`cc/layers/surface_layer.cc`, `viz SurfaceAggregator`).
//!
//! Anything else falls back to a window draw: a frame of another size or
//! region, a view whose last paint was not a 1:1 frame (resize catch-up,
//! stretch, page popup), software rendering and views never painted.

use super::shared_texture::FrameKey;
use smol::channel::{Receiver, Sender};
use std::collections::{HashMap, HashSet};
use std::future::poll_fn;
use std::pin::pin;
use std::sync::{LazyLock, Mutex};
use std::task::Poll;
use std::time::{Duration, Instant};

/// What a web view painted last: the frame it sampled and the physical size
/// it asked for. `None` means its paint depends on more than the frame.
static PAINTED: LazyLock<Mutex<HashMap<String, Painted>>> = LazyLock::new(Default::default);

/// Views that received a page frame since the pump last looked.
static PENDING: LazyLock<Mutex<Pending>> = LazyLock::new(Default::default);

#[derive(Default)]
struct Pending {
    views: HashSet<String>,
    typing: Option<Burst>,
}

// Chromium does not identify the frame containing a character. Only the
// first frame from the keyboard owner after a pause in typing gets priority.
// This is a scheduling hint, never an acknowledgement of input.
struct Burst {
    view: String,
    last: Instant,
    first: First,
}

#[derive(PartialEq)]
enum First {
    Waiting,
    Ready,
    Taken,
}

// A key repeat must never defeat the pause that gives Windows time to paint.
const QUIET: Duration = Duration::from_millis(300);

impl Pending {
    fn typed(&mut self, id: &str, now: Instant) {
        if let Some(burst) = &mut self.typing
            && burst.view == id
            && now.duration_since(burst.last) < QUIET
        {
            burst.last = now;
            return;
        }
        self.typing = Some(Burst {
            view: id.into(),
            last: now,
            first: First::Waiting,
        });
    }

    fn arrive(&mut self, id: &str, now: Instant) -> bool {
        self.views.insert(id.into());
        let Some(burst) = &mut self.typing else {
            return false;
        };
        if burst.first != First::Waiting
            || burst.view != id
            || now.duration_since(burst.last) >= QUIET
        {
            return false;
        }
        burst.first = First::Ready;
        true
    }

    fn blur(&mut self, id: &str) {
        if self.typing.as_ref().is_some_and(|burst| burst.view == id) {
            self.typing = None;
            let _ = FIRST.1.try_recv();
        }
    }

    fn take(&mut self) -> (Vec<String>, bool) {
        let first = self.typing.as_mut().is_some_and(|burst| {
            if burst.first != First::Ready {
                return false;
            }
            // The timer may have won the race with the frame.
            let _ = FIRST.1.try_recv();
            burst.first = First::Taken;
            true
        });
        (self.views.drain().collect(), first)
    }
}

// A bell for the pump only while it is delaying a batch. The pending frame
// itself is the source of truth, even if it arrived before the wait started.
static FIRST: LazyLock<(Sender<()>, Receiver<()>)> = LazyLock::new(|| smol::channel::bounded(1));

pub(super) async fn pause(timer: impl Future<Output = ()>) {
    smol::future::or(timer, async {
        let _ = FIRST.1.recv().await;
    })
    .await;
}

pub(super) async fn after_batch(timer: impl Future<Output = ()>) {
    rest(timer, &FIRST.1).await;
}

// A frame already waiting when the batch ends must not start another batch
// in the same turn. Check on the first poll of recv itself: a separate
// try_recv would leave a race before the pump actually goes to sleep.
async fn rest(timer: impl Future<Output = ()>, bell: &Receiver<()>) {
    let mut timer = pin!(timer);
    let mut next = pin!(bell.recv());
    let mut sleeping = false;
    let buffered = poll_fn(|cx| {
        if next.as_mut().poll(cx).is_ready() {
            return Poll::Ready(!sleeping);
        }
        sleeping = true;
        timer.as_mut().poll(cx).map(|_| false)
    })
    .await;
    if buffered {
        // Only the bell was consumed. Ready still skips the next slot wait.
        timer.await;
    }
}

pub(super) fn typed(id: &str) {
    if !super::gpu_mode::software_render()
        && super::focus::owns_focus(id)
        && let Ok(mut pending) = PENDING.lock()
    {
        pending.typed(id, Instant::now());
    }
}

pub(super) fn blur(id: &str) {
    if let Ok(mut pending) = PENDING.lock() {
        pending.blur(id);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Painted {
    key: FrameKey,
    want: (i32, i32),
}

/// CEF delivered a page frame of view `id` (any thread).
pub(crate) fn arrived(id: &str) {
    if let Ok(mut pending) = PENDING.lock()
        && pending.arrive(id, Instant::now())
    {
        let _ = FIRST.0.try_send(());
    }
    super::diag_why::tick("wake/page-frame");
    super::wake_pump();
}

/// The web view painted frame `key` 1:1 for the physical size `want`, and
/// nothing else of its paint depends on the frame. `None`: it did not.
pub(crate) fn painted(id: &str, key: Option<FrameKey>, want: (i32, i32)) {
    if let Ok(mut painted) = PAINTED.lock() {
        match key {
            Some(key) => {
                painted.insert(id.to_string(), Painted { key, want });
            }
            None => {
                painted.remove(id);
            }
        }
    }
}

/// Forget a closed view.
pub(crate) fn forget(id: &str) {
    if let Ok(mut painted) = PAINTED.lock() {
        painted.remove(id);
    }
    if let Ok(mut pending) = PENDING.lock() {
        pending.views.remove(id);
        pending.blur(id);
    }
}

/// Take the views with new page frames.
pub(crate) fn take_pending() -> (Vec<String>, bool) {
    PENDING
        .lock()
        .map(|mut pending| pending.take())
        .unwrap_or_default()
}

/// Copy the new frames of `ids` and report their damage. Returns whether all
/// of them are shown by presenting the last scene again; `false` asks for a
/// window draw (their paint then finds the frames copied already).
pub(crate) fn accept(ids: &[String], window: &gpui::Window) -> bool {
    let mut all = true;
    for id in ids {
        let last = PAINTED
            .lock()
            .ok()
            .and_then(|p| p.get(id.as_str()).copied());
        let Some(last) = last else {
            all = false;
            continue;
        };
        let shown = super::shared_texture::texture_for(id, window, last.want).is_some()
            && super::shared_texture::shown_key(id) == Some(last.key);
        all &= shown;
    }
    super::shared_texture::submit_copies(window);
    all
}

#[cfg(test)]
mod tests;
