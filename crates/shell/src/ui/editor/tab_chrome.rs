//! Полоса редакторских вкладок: файлы и панели прокручиваются одинаково.
use crate::colors::{rgba, tint};
use crate::ui::pane::TAB_GAP;
use gpui::{div, linear_color_stop, linear_gradient, prelude::*, px};
use kamin_theme::Palette;

/// How far the tabs melt into the panel where the strip cuts them.
const FADE: f32 = 26.0;

/// The ends of a strip behind which there are more tabs.
pub(crate) fn fades(scroll: &gpui::ScrollHandle, p: &Palette) -> impl Iterator<Item = gpui::Div> {
    let (before, all) = (-scroll.offset().x, scroll.max_offset().x);
    let ground = rgba(p.bg_base);
    let end = move |shown: bool, angle: f32| {
        shown.then(|| {
            div()
                .absolute()
                .top_0()
                .bottom_0()
                .w(px(FADE))
                .bg(linear_gradient(
                    angle,
                    linear_color_stop(tint(ground, 0.0), 0.0),
                    linear_color_stop(ground, 1.0),
                ))
        })
    };
    [
        end(before > px(1.0), 270.0).map(|fade| fade.left_0()),
        end(all - before > px(1.0), 90.0).map(|fade| fade.right_0()),
    ]
    .into_iter()
    .flatten()
}

pub(crate) fn strip(id: &'static str, scroll: &gpui::ScrollHandle) -> gpui::Stateful<gpui::Div> {
    strip_style(div(), id, scroll)
}

pub(crate) fn file_strip(
    scroll: &gpui::ScrollHandle,
    active: usize,
    reveal: bool,
) -> gpui::Stateful<gpui::Div> {
    // The absolute probe is the first child in the scroll handle.
    strip_style(
        reveal_tab(scroll, active + 1, reveal),
        "editor-tabs-strip",
        scroll,
    )
}

fn strip_style(
    base: gpui::Div,
    id: &'static str,
    scroll: &gpui::ScrollHandle,
) -> gpui::Stateful<gpui::Div> {
    base.id(id)
        .relative()
        .flex()
        .items_center()
        .gap(px(TAB_GAP))
        .flex_1()
        .min_w(px(0.0))
        .overflow_x_scroll()
        .track_scroll(scroll)
}

/// Overflow buttons change the strip width in the same frame as selection.
/// Correct the offset against measured children, without undoing a wheel scroll.
pub(crate) fn reveal_tab(scroll: &gpui::ScrollHandle, active: usize, reveal: bool) -> gpui::Div {
    let before = scroll.offset();
    let width = scroll.bounds().size.width;
    let max = scroll.max_offset();
    let scroll = scroll.clone();
    if reveal {
        scroll.scroll_to_item(active);
    }
    div().on_children_prepainted(move |_, window, _| {
        let view = scroll.bounds();
        if !reveal && view.size.width == width && scroll.max_offset() == max {
            return;
        }
        let Some(tab) = scroll.bounds_for_item(active) else {
            return;
        };
        let mut offset = scroll.offset();
        if tab.left() + offset.x < view.left() || tab.size.width > view.size.width {
            offset.x = view.left() - tab.left();
        } else if tab.right() + offset.x > view.right() {
            offset.x = view.right() - tab.right();
        }
        if offset != scroll.offset() {
            scroll.set_offset(offset);
        }
        if before != offset || max != scroll.max_offset() {
            window.on_next_frame(|window, _| window.refresh());
        }
    })
}
