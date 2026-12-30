//! The background of the program: a photo or colours, how far back it stands,
//! and how much of it the panels hide.

use super::picker::picker;
use super::tiles::{ROOM, photos, ready_tiles};
use super::{PAD, Pen, View};
use crate::backdrop::{Kind, Look, MOST_BLUR};
use crate::colors::rgba;
use crate::events::StyleEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use crate::ui::motion::glide::Strip;
use crate::ui::pane;
use crate::ui::slider::slider;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use std::ops::RangeInclusive;

/// Below this the text of a panel is lost on a bright photo.
const LEAST_PANELS: f32 = 50.0;

/// What the background is: a switch and what belongs to its choice.
pub(super) fn background(view: &View, pen: Pen) -> Vec<AnyElement> {
    let kind = view.look.kind;
    let content = match kind {
        Kind::Photo => vec![photos(view, pen).into_any_element()],
        _ => vec![
            ready_tiles(view, pen).into_any_element(),
            picker(view, pen).into_any_element(),
        ],
    };
    let first = match kind {
        Kind::Photo => Some(("Blur", "style-blur", 8.0..=MOST_BLUR, view.look.blur)),
        Kind::Corners => Some(("Size", "style-reach", 0.0..=100.0, view.look.reach)),
        Kind::Gradient | Kind::Colour => None,
    };
    let first = first.map(|(name, id, range, value)| {
        look_slider(
            name,
            id,
            range,
            value,
            view,
            pen,
            move |look, value| match kind {
                Kind::Photo => look.blur = value,
                _ => look.reach = value,
            },
        )
    });
    let depth = look_slider(
        "Depth",
        "style-depth",
        0.0..=100.0,
        view.look.depth,
        view,
        pen,
        |look, value| look.depth = value,
    );
    let form = crate::ui::motion::adaptive::Form {
        id: "background-controls",
        key: kind as usize,
        content: content.into_iter().chain(first).collect(),
    };
    vec![
        kinds(view, pen).into_any_element(),
        form.into_any_element(),
        depth,
        opacity(view, pen),
    ]
}

fn kinds(view: &View, pen: Pen) -> impl IntoElement {
    const WAYS: Strip = pane::switch_strip("style-kinds");
    let item = |id: &'static str, text: &'static str, kind: Kind| {
        let look = Look {
            kind,
            ..view.look.clone()
        };
        pane::switch_item(WAYS, id, text, view.look.kind == kind, pen.p)
            .flex_1()
            .justify_center()
            .focus_ring(id, 7.0, rgba(pen.p.accent_primary))
            .on_press(pen.styles(StyleEvent::Picture(look, true)))
    };
    let switch = pane::switch(WAYS, pen.p)
        .bg(rgba(pen.p.glass.track))
        .child(item("kind-photo", "Photo", Kind::Photo))
        .child(item("kind-gradient", "Gradient", Kind::Gradient))
        .child(item("kind-corners", "Corners", Kind::Corners))
        .child(item("kind-color", "Color", Kind::Colour))
        .child(WAYS.layer());
    let below = px(12.0 - ROOM); // the tiles bring the rest
    div().flex_shrink_0().px(px(PAD)).pb(below).child(switch)
}

fn look_slider(
    name: &'static str,
    id: &'static str,
    range: RangeInclusive<f32>,
    value: f32,
    view: &View,
    pen: Pen,
    set: impl Fn(&mut Look, f32) + 'static,
) -> AnyElement {
    let (tx, look) = (pen.tx.clone(), view.look.clone());
    let control = slider(id, value, range, pen.p, move |value, done, _| {
        let mut look = look.clone();
        set(&mut look, value);
        let _ = tx.try_send(ShellEvent::Style(StyleEvent::Picture(look, done)));
    });
    row(name, control, pen).into_any_element()
}

/// How much of the picture the panels hide.
fn opacity(view: &View, pen: Pen) -> AnyElement {
    let tx = pen.tx.clone();
    let range = LEAST_PANELS..=100.0;
    let id = "style-panel-opacity";
    let control = slider(id, view.look.panels, range, pen.p, move |value, done, _| {
        let _ = tx.try_send(ShellEvent::Style(StyleEvent::Panels(value, done)));
    });
    row("Panel opacity", control, pen).into_any_element()
}

/// Joined | Islands.
pub(super) fn panels(pen: Pen) -> impl IntoElement {
    const WAYS: Strip = pane::switch_strip("style-panels");
    let islands = kamin_metrics::islands();
    let item = |id: &'static str, text: &'static str, on: bool| {
        let act = pen.styles(StyleEvent::Islands(id == "panels-islands"));
        pane::switch_item(WAYS, id, text, on, pen.p)
            .flex_1()
            .justify_center()
            .focus_ring(id, 7.0, rgba(pen.p.accent_primary))
            .on_press(act)
    };
    let switch = pane::switch(WAYS, pen.p)
        .bg(rgba(pen.p.glass.track))
        .child(item("panels-joined", "Joined", !islands))
        .child(item("panels-islands", "Islands", islands))
        .child(WAYS.layer());
    row("Panels", switch.into_any_element(), pen)
}

pub(super) fn row(name: &'static str, control: AnyElement, pen: Pen) -> gpui::Div {
    div()
        .flex_shrink_0()
        .min_h(px(38.0))
        .px(px(PAD))
        .flex()
        .items_center()
        .gap(px(12.0))
        .child(
            div()
                .flex_shrink_0()
                .w(px(96.0))
                .text_color(rgba(pen.p.glass.ink_2))
                .child(name),
        )
        .child(div().flex_1().min_w(px(0.0)).child(control))
}
