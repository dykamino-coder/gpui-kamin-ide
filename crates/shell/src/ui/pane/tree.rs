//! A line of a tree: of the files and of the views that extensions add.

use crate::colors::rgba;
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::{Axis, Ground, Strip};
use crate::ui::motion::turn::folding;
use gpui::prelude::*;
use gpui::{AnyElement, Div, SharedString, Stateful, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// Every line has this height: the list counts on it.
pub(crate) const LINE_H: f32 = 28.0;
/// The list stands this far from the sides of its panel.
pub(crate) const PAD_X: f32 = 8.0;
pub(crate) const RADIUS: f32 = 7.0;
const STEP: f32 = 15.0;
const CHEVRON: f32 = 12.0;
/// The side of the icon of a line.
pub(crate) const ICON: f32 = 15.0;

fn indent(depth: f32) -> f32 {
    8.0 + depth * STEP
}

/// The lines of the tree `name` share the highlight and the ground of the
/// selected one.
pub(crate) fn strip(name: &str) -> Strip {
    Strip::named(name, Axis::Down, RADIUS)
}

/// How a line is selected.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Selected {
    No,
    Alone,
    /// One of several: each has a ground of its own.
    Among,
}

impl Selected {
    pub(crate) fn of(selected: bool, count: usize) -> Self {
        match (selected, count) {
            (false, _) => Self::No,
            (true, 0 | 1) => Self::Alone,
            (true, _) => Self::Among,
        }
    }
}

/// Every tree commits on release, including the Design example. GPUI cancels
/// the pending click on drag and invokes it for keyboard activation. A second
/// click must still toggle a folder. The tree decides what modifiers mean.
pub(crate) fn line(
    id: SharedString,
    strip: Strip,
    depth: f32,
    selected: Selected,
    p: &Palette,
    activate: impl Fn(gpui::Modifiers) + 'static,
) -> Stateful<Div> {
    let (chosen, bright) = (rgba(p.bg_surface), rgba(p.text_primary));
    let ground = match selected {
        Selected::No => Ground::Hover(rgba(p.raise)),
        Selected::Alone => Ground::Chosen(chosen),
        Selected::Among => Ground::Own,
    };
    let line = div().id(id.clone()).group(id.clone());
    strip
        .cell(line, id, ground)
        .flex()
        .items_center()
        .gap(px(7.0))
        .w_full()
        .h(px(LINE_H))
        .pl(px(indent(depth)))
        .pr(px(m::SPACE_2))
        .whitespace_nowrap()
        .overflow_hidden()
        // The line of a target for a dragged file takes no place
        .border_1()
        .border_color(gpui::transparent_black())
        .rounded(px(RADIUS))
        .text_size(px(m::FS_LINE))
        .cursor_pointer()
        .on_click(move |event, _, _| activate(event.modifiers()))
        .when(selected == Selected::Among, |line| line.bg(chosen))
        .text_color(if selected == Selected::No {
            rgba(p.text_secondary)
        } else {
            bright
        })
}

/// What stands before the icon: the arrow of a folder, a wait, or nothing.
pub(crate) enum Lead {
    None,
    Folded,
    Open,
    Loading(SharedString),
}

impl Lead {
    pub(crate) fn of(expandable: bool, expanded: bool) -> Self {
        match (expandable, expanded) {
            (false, _) => Self::None,
            (true, false) => Self::Folded,
            (true, true) => Self::Open,
        }
    }
}

pub(crate) fn lead(lead: Lead, p: &Palette) -> AnyElement {
    let ink = rgba(p.text_muted);
    let arrow = |open, name| {
        let icon = ui_icon(name, CHEVRON).text_color(ink);
        folding("arrow", open, icon).into_any_element()
    };
    match lead {
        Lead::None => div().flex_shrink_0().size(px(CHEVRON)).into_any_element(),
        Lead::Folded => arrow(false, "chevron-right"),
        Lead::Open => arrow(true, "chevron-down"),
        Lead::Loading(id) => div()
            .flex_shrink_0()
            .size(px(CHEVRON))
            .child(crate::ui::waiting::waiting(id, CHEVRON, ink))
            .into_any_element(),
    }
}

/// The name in the line `line`: in its own colour `ink`, or brightening with
/// the line. It ends with dots where there is no more place.
pub(crate) fn name(
    text: impl Into<SharedString>,
    line: SharedString,
    ink: Option<gpui::Rgba>,
    p: &Palette,
) -> Stateful<Div> {
    let bright = rgba(p.text_primary);
    // A text knows of the pointer only with an id
    div()
        .flex_1()
        .min_w(px(0.))
        .overflow_hidden()
        .id("name")
        .map(|name| match ink {
            Some(ink) => name.text_color(ink),
            None => name.group_hover(line, move |s| s.text_color(bright)),
        })
        .child(div().w_full().truncate().child(text.into()))
}

/// A line in the place of what a folder holds.
pub(crate) fn note(text: &'static str, depth: f32, p: &Palette) -> gpui::Div {
    div()
        .w_full()
        .h(px(LINE_H))
        .flex()
        .items_center()
        // Under the names of its level
        .pl(px(indent(depth) + CHEVRON + 7.0))
        .text_size(px(m::FS_XS))
        .text_color(rgba(p.text_muted))
        .child(text)
}
