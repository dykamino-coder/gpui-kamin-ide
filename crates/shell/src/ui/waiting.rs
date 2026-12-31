//! "Wait": three dots, one of them bright. The bright place goes on three times a
//! second with the common tick (`anim_tick`), and only this square is drawn.

use gpui::prelude::*;
use gpui::{AnyElement, Rgba, div, px};

const DOTS: u64 = 3;
const STEP_MS: u64 = 320;
/// How much of its colour a dot keeps while another one is bright.
const DIM: f32 = 0.35;

/// `side` is the square the dots stand in.
pub(crate) fn waiting(id: impl Into<gpui::ElementId>, side: f32, color: Rgba) -> AnyElement {
    if crate::win_integration::reduce_motion() {
        return dots(side, color, None);
    }
    crate::ui::ticking::ticking(id, STEP_MS, move |step| {
        dots(side, color, Some(step % DOTS))
    })
    .size(px(side))
    .flex_shrink_0()
    .into_any_element()
}

fn dots(side: f32, color: Rgba, bright: Option<u64>) -> AnyElement {
    let dot = (side / 5.0).round().max(2.0);
    let all = (0..DOTS).map(|at| {
        let lit = bright.is_none_or(|bright| bright == at);
        let shown = if lit { 1.0 } else { DIM };
        div()
            .size(px(dot))
            .rounded_full()
            .bg(crate::colors::tint(color, color.a * shown))
    });
    div()
        .size(px(side))
        .flex_shrink_0()
        .flex()
        .items_center()
        .justify_between()
        .children(all)
        .into_any_element()
}
