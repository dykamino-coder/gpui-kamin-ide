//! Общий вид редакторских вкладок: файлы и панели используют одну геометрию.
use crate::colors::{rgba, tint};
use gpui::{SharedString, div, prelude::*, px};
use kamin_metrics as m;
use kamin_theme::Palette;

pub(crate) fn tab(id: SharedString, active: bool, p: &Palette) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id.clone())
        .group(id)
        .relative()
        .flex()
        .items_center()
        .gap(px(6.0))
        .h(px(24.0))
        .flex_shrink_0()
        .pl(px(10.0))
        .pr(px(6.0))
        .rounded(px(m::RADIUS_SM))
        .text_size(px(m::FS_LABEL))
        .letter_spacing(px(m::FS_LABEL * 0.02))
        .font_weight(gpui::FontWeight::MEDIUM)
        .text_color(rgba(p.text_secondary))
        .cursor_pointer()
        .when(active, |t| {
            t.bg(tint(rgba(p.accent_primary), 0.16))
                .text_color(rgba(p.text_primary))
        })
        .when(!active, |t| {
            t.hover(|s| {
                s.bg(tint(rgba(p.bg_surface), 0.5))
                    .text_color(rgba(p.text_primary))
            })
        })
}

pub(crate) fn label(name: String, group: SharedString, active: bool, p: &Palette) -> gpui::Div {
    let fg = rgba(p.text_primary);
    div()
        .whitespace_nowrap()
        .child(name)
        .when(!active, |d| d.group_hover(group, move |s| s.text_color(fg)))
}

pub(crate) fn close(
    id: SharedString,
    group: SharedString,
    active: bool,
    p: &Palette,
) -> gpui::Stateful<gpui::Div> {
    let hover = tint(rgba(p.bg_overlay), 0.6);
    div()
        .id(id)
        .w(px(16.0))
        .h(px(16.0))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_XS))
        .hover(move |s| s.bg(hover).opacity(1.0))
        .when(active, |d| d.opacity(0.7))
        .when(!active, |d| {
            d.opacity(0.0).group_hover(group, |s| s.opacity(0.7))
        })
        .child(crate::ui::icon::codicon("\u{ea76}", 11.0))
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
        .gap(px(4.0))
        .flex_1()
        .min_w(px(0.0))
        .px(px(m::SPACE_2))
        .py(px(m::SPACE_1))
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
