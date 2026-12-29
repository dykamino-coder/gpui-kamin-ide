//! Полоса редакторских вкладок: файлы и панели прокручиваются одинаково.
use crate::backdrop::{paint_cut, panel_wash};
use crate::ui::pane::TAB_GAP;
use gpui::{Bounds, canvas, div, point, prelude::*, px, size};
use kamin_theme::Palette;

/// How far the tabs melt into the panel where the strip cuts them.
const FADE: f32 = 26.0;

/// The ends of a strip behind which there are more tabs.
pub(crate) fn fades(
    scroll: &gpui::ScrollHandle,
    p: &'static Palette,
) -> impl Iterator<Item = gpui::Div> {
    let (before, all) = (-scroll.offset().x, scroll.max_offset().x);
    // The ground of the panel, a line of it more hidden than the one before.
    let end = move |shown: bool, to_left: bool| {
        shown.then(|| {
            let ground = canvas(
                |_, _, _| {},
                move |at, (), window, _| {
                    let width = f32::from(at.size.width);
                    // From the end inwards: a part of a pixel stays there otherwise.
                    for line in 0..width as usize {
                        let (x, broad) = if line == 0 {
                            (-1.0, 2.0)
                        } else {
                            (line as f32, 1.0)
                        };
                        let left = if to_left {
                            at.left() + px(x)
                        } else {
                            at.right() - px(x + broad)
                        };
                        let part =
                            Bounds::new(point(left, at.top()), size(px(broad), at.size.height));
                        // Its last part hides all: no edge of an icon stays there.
                        let to_end = 1.0 - (line as f32 + 0.5) / width;
                        let hidden = (to_end * 1.4).min(1.0);
                        window.with_element_opacity(Some(hidden), |window| {
                            paint_cut(window, part, panel_wash(p), p);
                        });
                    }
                },
            );
            div()
                .absolute()
                .top_0()
                .bottom_0()
                .w(px(FADE))
                // A strip with no room for two of them.
                .max_w(gpui::relative(0.5))
                .child(ground.size_full())
        })
    };
    [
        end(before > px(1.0), true).map(|fade| fade.left_0()),
        end(all - before > px(1.0), false).map(|fade| fade.right_0()),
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
