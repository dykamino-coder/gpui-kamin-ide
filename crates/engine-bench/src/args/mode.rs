//! Bench modes distinguish complete trajectories from single-frame samples.

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Mode {
    Cold,
    Warm,
    Both,
    Relayout,
    /// One wheel step on the root scroller before each frame (`frames::WHEEL_STEP`).
    Scroll,
    /// A complete live-vsync trajectory, with no single-frame timing claim.
    Smooth,
    /// Local markup edits between frames (`edit::Edit`, `edits`).
    Edit,
    /// Pointer moves over a drawn frame, each a query of the element under
    /// it (`pointer_moves`): its time and work, no frame.
    Pointer,
    /// Wheel steps at a fixed cadence under a still pointer on the live clock
    /// (`run::hover_wheel`): the content moving under the pointer changes its
    /// hover, whose transitions run between the steps.
    HoverScroll,
}

impl Mode {
    /// Modes on the live clock: no deterministic animation elapsed is set.
    pub(crate) fn live(self) -> bool {
        matches!(self, Self::Smooth | Self::HoverScroll)
    }
}

#[cfg(windows)]
impl Mode {
    pub(crate) fn phases(self) -> &'static [(&'static str, bool)] {
        match self {
            Self::Cold => &[("cold", true)],
            Self::Warm => &[("warm", false)],
            Self::Both => &[("cold", true), ("warm", false)],
            Self::Relayout => &[("relayout", false)],
            Self::Scroll => &[("scroll", false)],
            Self::Edit | Self::Smooth | Self::Pointer | Self::HoverScroll => &[],
        }
    }
}
