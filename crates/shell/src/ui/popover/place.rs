//! Where a sheet stands, and how wide it is.

use super::placement::{Frame, Side, fit, place};
use crate::probe::registry::bounds_of;
use crate::ui::motion::bloom::top_of;
use gpui::{Bounds, Pixels, point, px, size};

/// Between the window of the program and a sheet.
pub(super) const MARGIN: f32 = 8.0;

/// Where a sheet stands.
#[derive(Clone, Copy)]
pub(crate) enum Place {
    /// Beside a thing of the window, from its first edge on.
    Beside {
        anchor: [f32; 4],
        side: Side,
        gap: f32,
    },
    /// In the middle, this share of the height below the upper edge.
    Top(f32),
    Centre,
}

impl Place {
    /// Under the button `trigger`; `otherwise` when it is not on the screen.
    pub(crate) fn below(trigger: &str, otherwise: [f32; 4]) -> Self {
        Self::by(trigger, otherwise, Side::Below, 6.0)
    }

    pub(crate) fn by(trigger: &str, otherwise: [f32; 4], side: Side, gap: f32) -> Self {
        let anchor = bounds_of(trigger).unwrap_or(otherwise);
        Self::Beside { anchor, side, gap }
    }

    /// Beside the row that leads on to it: its first row stands at that row.
    pub(crate) fn cascade(row: &str) -> Self {
        let [x, y, w, h] = bounds_of(row).unwrap_or_default();
        let pad = super::menu::PAD;
        Self::Beside {
            anchor: [x, y - pad, w + pad, h],
            side: Side::Right,
            gap: 4.0,
        }
    }

    /// At the pointer.
    pub(crate) fn pointer(x: f32, y: f32) -> Self {
        let (anchor, side) = ([x, y, 0.0, 0.0], Side::Below);
        Self::Beside {
            anchor,
            side,
            gap: 0.0,
        }
    }

    pub(super) fn frame(self, desired: [f32; 2], viewport: [f32; 2]) -> Frame {
        match self {
            Self::Beside {
                mut anchor,
                side,
                gap,
            } => {
                // `fit` centres along the other side: give it an anchor of our size.
                let cross = usize::from(matches!(side, Side::Right));
                anchor[cross + 2] = desired[cross];
                fit(anchor, desired, viewport, side, gap)
            }
            Self::Top(share) => {
                let anchor = [viewport[0] / 2.0, viewport[1] * share, 0.0, 0.0];
                fit(anchor, desired, viewport, Side::Below, 0.0)
            }
            Self::Centre => {
                let size = [0, 1].map(|i| desired[i].min((viewport[i] - 2.0 * MARGIN).max(0.0)));
                let origin = [0, 1].map(|i| (viewport[i] - size[i]) / 2.0);
                Frame {
                    origin: place(origin, size, viewport, MARGIN),
                    size,
                }
            }
        }
    }

    pub(super) fn opener(self, at: Bounds<Pixels>) -> Bounds<Pixels> {
        let Self::Beside { anchor, .. } = self else {
            return top_of(at);
        };
        let [x, y, w, h] = anchor.map(px);
        let least = px(20.0);
        Bounds::new(point(x, y), size(w.max(least), h.max(least)))
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Width {
    Of(f32),
    /// As wide as its content, but not less than this.
    AtLeast(f32),
    /// The same, but not more than the second.
    Between(f32, f32),
}
