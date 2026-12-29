//! Позднее размещение (LatePlace): заместитель ждёт места в строке и сдвигается к нему при
//! prepaint.

use super::SpotCell;
use crate::hooks::Hooks;
use gpui::{AnyElement, App, Bounds, Edges, LayoutId, Pixels, Window, px};
mod shift;
pub(super) use shift::late_shift;
mod spot;
pub(crate) use spot::spot_place;
pub use spot::spot_probe;

pub struct LatePlace {
    pub child: AnyElement,
    pub spot: SpotCell,
}

impl Hooks for LatePlace {
    type Layout = LayoutId;
    type Prepaint = ();

    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> (LayoutId, Self::Layout) {
        let layout_id = self.child.request_layout(window, cx);
        (layout_id, layout_id)
    }

    fn prepaint(
        &mut self,
        _bounds: Bounds<Pixels>,
        layout_id: &mut Self::Layout,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::Prepaint {
        let placed = placed_box(*layout_id, self.spot.get(), window);
        let child = &mut self.child;
        window.set_layout_placed_origin(*layout_id, placed.origin);
        child.prepaint_at(gpui::point(px(0.0), px(0.0)), window, cx);
    }

    fn paint(
        &mut self,
        _bounds: Bounds<Pixels>,
        _request: &mut Self::Layout,
        _prepaint: &mut Self::Prepaint,
        window: &mut Window,
        cx: &mut App,
    ) {
        crate::hooks::paint_reopen(window, |window| self.child.paint(window, cx));
    }
}

/// The laid-out box `id` at the place `now` gives it, unrounded.
pub(crate) fn placed_box(id: LayoutId, now: super::Spot, window: &mut Window) -> Bounds<Pixels> {
    let bounds = Bounds {
        origin: window.layout_origin_unrounded(id),
        size: window.layout_size_unrounded(id),
    };
    let laid = window.final_layout(id, window.layout_tree_id());
    debug_assert!(laid.is_some(), "a placed box is laid out");
    let margin = laid.map(|l| l.margin).unwrap_or_default();
    placed_bounds(bounds, margin, now)
}

/// Та же статическая позиция нужна layout-пробе до запуска prepaint.
///
/// `margin` is the used margin of the box: the shift aligns its border box in the
/// static-position rectangle, but the box it aligns there is the margin box
/// (CSS 2.1 §10.3.7, css-align-3 §5.1).
pub(crate) fn placed_bounds(
    mut bounds: Bounds<Pixels>,
    margin: Edges<Pixels>,
    now: super::Spot,
) -> Bounds<Pixels> {
    let shift = late_shift(bounds, now);
    let (kx, ky) = hang(now);
    let margin = gpui::point(
        margin.left * (1. - kx) - margin.right * kx,
        margin.top * (1. - ky) - margin.bottom * ky,
    );
    // Ось, которую задал содержащий блок, раскладка уже разрешила — щуп
    // её не трогает; по свободной оси к дырке добавляется поле (§10.3.7:
    // от статической позиции коробку отодвигает `margin`).
    let shift = gpui::point(
        if now.fixed_axes.0 {
            px(0.0)
        } else {
            shift.x + margin.x
        },
        if now.fixed_axes.1 {
            px(0.0)
        } else {
            shift.y + margin.y
        },
    );
    bounds.origin += shift;
    bounds
}

/// The share of the box `late_shift` puts at its point of the static-position
/// rectangle, on each axis: 0 is its left or top edge, 1 the right or bottom one.
fn hang(now: super::Spot) -> (f32, f32) {
    let on = |yes: bool| if yes { 1. } else { 0. };
    match (now.next_line.is_some(), now.self_align) {
        (true, Some(k)) if !now.vertical && now.line_rect => k,
        (true, _) => (0., 0.),
        (false, Some(k)) if now.block_strut => k,
        (false, _) if now.vertical => (on(now.vertical_rl), on(now.rtl && now.block_strut)),
        (false, _) if now.rotated => (0., on(now.rtl)),
        (false, _) => (
            on(now.rtl && (now.block_strut || now.fixed_axes == (false, true))),
            0.,
        ),
    }
}
