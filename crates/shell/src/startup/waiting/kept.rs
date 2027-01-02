//! The ring of this launch: what it is made of, for the window of the wait and
//! then for the window of the program, which goes on with the same picture.

use super::ring::art::{Stand, State};
use super::ring::layer::Layer;
use std::sync::mpsc::Receiver;
use std::sync::{Mutex, PoisonError};
use std::time::Instant;
use windows::Win32::Graphics::Direct3D11::ID3D11Device;

pub(super) struct Kept {
    /// When it came up; `None` while nobody has seen it.
    pub(super) began: Option<Instant>,
    /// The pictures of both windows are made with it.
    pub(super) d3d: ID3D11Device,
    pub(super) stand: Stand,
    /// Behind the ring: the ground of the window and the cross.
    pub(super) behind: [Layer; 2],
    pub(super) loads: State,
    /// Comes once the first picture is on the screen.
    pub(super) ready: Receiver<State>,
    pub(super) words: Layer,
    pub(super) sign: Option<Layer>,
}

static KEPT: Mutex<Slot> = Mutex::new(Slot::Empty);

/// The pictures are megabytes. Once the window of the program has asked for
/// them nobody will again, so a late one is not put in.
enum Slot {
    Empty,
    Full(Box<Kept>),
    Closed,
}

impl Slot {
    fn keep(&mut self, kept: Kept) {
        if !matches!(self, Self::Closed) {
            *self = Self::Full(Box::new(kept));
        }
    }

    /// It comes up now. `false`: the program was faster, and there is no ring in
    /// this launch.
    fn show(&mut self, now: Instant) -> bool {
        let Self::Full(kept) = self else {
            return false;
        };
        kept.began = Some(now);
        true
    }

    /// What the person sees, to go on with. One that never came up is dropped.
    fn take(&mut self) -> Option<Kept> {
        match std::mem::replace(self, Self::Closed) {
            Self::Full(kept) => Some(*kept).filter(|kept| kept.began.is_some()),
            Self::Empty | Self::Closed => None,
        }
    }
}

pub(super) fn keep(kept: Kept) {
    (KEPT.lock().unwrap_or_else(PoisonError::into_inner)).keep(kept);
}

pub(super) fn show(now: Instant) -> bool {
    (KEPT.lock().unwrap_or_else(PoisonError::into_inner)).show(now)
}

/// Something more of the same ring, unless it has been taken.
pub(super) fn add(more: impl FnOnce(&mut Kept)) {
    if let Slot::Full(kept) = &mut *KEPT.lock().unwrap_or_else(PoisonError::into_inner) {
        more(kept);
    }
}

pub(super) fn take() -> Option<Kept> {
    (KEPT.lock().unwrap_or_else(PoisonError::into_inner)).take()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ring() -> Kept {
        let stand = Stand {
            window: (320, 240),
            scale: 1.0,
            dark: true,
        };
        Kept {
            began: None,
            d3d: crate::startup::waiting::scene::software().unwrap(),
            stand,
            behind: [stand.ground(), stand.cross()],
            loads: stand.state(false),
            ready: std::sync::mpsc::channel().1,
            words: stand.cross(),
            sign: None,
        }
    }

    #[test]
    fn a_ring_that_comes_too_late_is_not_kept() {
        let mut slot = Slot::Empty;
        slot.keep(ring());
        assert!(slot.show(Instant::now()));
        assert!(slot.take().is_some());
        slot.keep(ring());
        assert!(slot.take().is_none(), "nobody would ever free it");

        let mut early = Slot::Empty;
        assert!(early.take().is_none());
        early.keep(ring());
        assert!(early.take().is_none(), "the program was there first");
    }

    #[test]
    fn a_launch_faster_than_the_ring_has_none() {
        let mut slot = Slot::Empty;
        slot.keep(ring());
        assert!(
            slot.take().is_none(),
            "nobody has seen it: nothing to go on with"
        );
        assert!(!slot.show(Instant::now()), "nor does it come up afterwards");
    }
}
