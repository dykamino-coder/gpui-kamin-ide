//! A box at its static position that its paragraph places: its placement decides its
//! geometry, so at that placement it gives itself to its scrollport's range
//! (`scroll_extent::placed`). TRANSITIONAL(oof-placement-in-layout): layout will place it.

use gpui::{AnyElement, Bounds, LayoutId, Pixels, Point, Window, point, px, size};
use std::{cell::Cell, rc::Rc};

/// `el`, the box of DOM node `node` at its static position, which its
/// paragraph places (hung by its inline start when `hang` carries the shift
/// of `InlineStartHang`): wrapped so the placement knows its layout node,
/// with the `OverlayAt::placed` that carries it.
pub fn placed_overlay(
    el: AnyElement,
    node: u64,
    hang: Option<Rc<Cell<Pixels>>>,
) -> (AnyElement, Option<PlacedOverlay>) {
    use crate::hooks::IntoHooked;
    let slot = Rc::default();
    let el = crate::text::paragraph::probes::LayoutTap {
        child: el,
        slot: Rc::clone(&slot),
    }
    .hooked();
    (el, Some(PlacedOverlay { node, slot, hang }))
}

/// A box at its static position whose placement by its paragraph decides
/// its geometry (`OverlayAt::placed`).
#[derive(Clone, Debug, PartialEq)]
pub struct PlacedOverlay {
    /// Its DOM node, naming it in its scrollport's range.
    pub node: u64,
    /// The layout node of the box (`LayoutTap`).
    pub slot: Rc<Cell<Option<LayoutId>>>,
    /// The shift along the line of `InlineStartHang`, when it hangs the box.
    pub hang: Option<Rc<Cell<Pixels>>>,
}

impl PlacedOverlay {
    /// The box, a layout root just prepainted at `origin` (in layout
    /// coordinates), gives what it reaches to its scrollport's range; in a
    /// turned paragraph (`turn`) it lies where the turn takes it, hung by its
    /// block-start side on the line.
    pub(crate) fn report(
        &self,
        origin: Point<Pixels>,
        turn: Option<&crate::text::vertical::VerticalPaint>,
        window: &Window,
    ) {
        let Some(id) = self.slot.get() else { return };
        let reach = window.layout_overflow_contribution(id);
        // `InlineStartHang` hangs the box by its inline start: it lies where
        // its prepaint shifted it.
        let hang = point(self.hang.as_ref().map_or(px(0.), |s| s.get()), px(0.));
        let rect = Bounds {
            origin: origin + hang + reach.origin,
            size: reach.size,
        };
        let rect = match turn {
            Some(turn) => Bounds {
                origin: turn.map(rect, rect.size.height).origin,
                size: size(rect.size.height, rect.size.width),
            },
            None => rect,
        };
        crate::interactive::scroll_extent::placed::report(window, self.node | 1 << 63, rect);
    }
}
