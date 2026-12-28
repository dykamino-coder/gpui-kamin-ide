//! The background of the program: a photo or colours, how far back it stands,
//! and how much of it the panels hide.

use super::{PAD, Pen, View, chosen_line};
use crate::backdrop::{Kind, Look, MOST_BLUR, Tint, drawn, thumbs};
use crate::colors::rgba;
use crate::events::StyleEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::colour_field;
use crate::ui::focus_ring::{FocusRing, focusable};
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::Strip;
use crate::ui::pane;
use crate::ui::slider::slider;
use gpui::prelude::*;
use gpui::{AnyElement, ObjectFit, RenderImage, SharedString, canvas, div, img, px};
use std::ops::RangeInclusive;
use std::sync::Arc;

const TILE_H: f32 = 45.0;
const RADIUS: f32 = 10.0;
const FIELD_H: f32 = 98.0;
/// Below this the text of a panel is lost on a bright photo.
const LEAST_PANELS: f32 = 50.0;

fn picture(photo: &Arc<RenderImage>, radius: f32) -> impl IntoElement {
    img(photo.clone())
        .absolute()
        .inset_0()
        .size_full()
        .rounded(px(radius))
        .object_fit(ObjectFit::Cover)
}

/// A small copy of the photo behind the program.
pub(super) fn shown_photo(view: &View, radius: f32) -> Option<AnyElement> {
    if view.look.kind != Kind::Photo {
        return Some(shown_drawn(radius).into_any_element());
    }
    let name = &view.look.photo;
    let known = thumbs::built_in().iter().find(|(of, _)| of == name);
    let photo = match known {
        Some((_, photo)) => photo,
        None if *name == view.look.own => view.own_photo?,
        None => return None,
    };
    Some(picture(photo, radius).into_any_element())
}

/// The colours change under the hand: the picture of the window is there
/// already, and is not made a second time.
fn shown_drawn(radius: f32) -> impl IntoElement {
    let paint = canvas(
        |_, _, _| {},
        |at, (), window, _| {
            if let Some(shown) = crate::backdrop::shown() {
                let _ = window.paint_image(at, at, Default::default(), shown.image, 0, false);
            }
        },
    );
    div()
        .absolute()
        .inset_0()
        .rounded(px(radius))
        .overflow_hidden()
        .child(paint.size_full())
}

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
    (std::iter::once(kinds(view, pen).into_any_element()))
        .chain(content)
        .chain(first)
        .chain([depth, opacity(view, pen)])
        .collect()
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
    div().flex_shrink_0().px(px(PAD)).pb(px(10.0)).child(switch)
}

fn tiles() -> gpui::Div {
    div()
        .flex_shrink_0()
        .px(px(PAD))
        .pt(px(2.0))
        .grid()
        .grid_cols(5)
        .gap(px(8.0))
}

fn photos(view: &View, pen: Pen) -> impl IntoElement {
    let look = |name: &str| Look {
        photo: name.into(),
        ..view.look.clone()
    };
    let built_in = (thumbs::built_in().iter()).map(|(name, photo)| {
        let hint = name[..1].to_uppercase() + &name[1..];
        let on = view.look.photo == *name;
        tile(name, hint, photo, on, look(name), pen)
    });
    let own = (view.own_photo.iter()).map(|photo| {
        let name = &view.look.own;
        let on = view.look.photo == *name;
        tile(name, "Your photo".into(), photo, on, look(name), pen)
    });
    tiles()
        .children(built_in.chain(own).collect::<Vec<_>>())
        .child(add_tile(pen))
}

fn ready_tiles(view: &View, pen: Pen) -> impl IntoElement {
    tiles().children(drawn::ready(view.look.kind, view.dark).iter().map(|ready| {
        let look = (view.look).coloured(|colours| colours.copy_from_slice(&ready.colours));
        let on = view.look.colours() == ready.colours;
        tile(ready.name, ready.name.into(), &ready.small, on, look, pen)
    }))
}

/// The colours of the background, and the field that changes one of them.
fn picker(view: &View, pen: Pen) -> impl IntoElement {
    let (number, at) = view.picked;
    let change = || {
        let tx = pen.tx.clone();
        move |colour, done, _: &mut gpui::App| {
            let event = StyleEvent::Colour(colour, done);
            let _ = tx.try_send(ShellEvent::Style(event));
        }
    };
    let names: &[_] = match view.look.colours().len() {
        1 => &[("colour-one", "Color")],
        _ => &[("colour-one", "Top left"), ("colour-two", "Bottom right")],
    };
    let wells = (view.look.colours().iter().zip(names).enumerate())
        .map(|(i, (tint, (id, name)))| well(id, name, *tint, i, number == i, pen));
    div()
        .flex_shrink_0()
        .px(px(PAD))
        .pt(px(12.0))
        .pb(px(4.0))
        .flex()
        .gap(px(12.0))
        .child(
            div()
                .flex_1()
                .min_w(px(0.0))
                .flex()
                .flex_col()
                .gap(px(10.0))
                .child(colour_field::field("style-field", at, FIELD_H, change()))
                .child(colour_field::hues("style-hues", at, change())),
        )
        .child(
            div()
                .flex_shrink_0()
                .w(px(128.0))
                .flex()
                .flex_col()
                .gap(px(6.0))
                .children(wells),
        )
}

fn well(
    id: &'static str,
    name: &'static str,
    tint: Tint,
    number: usize,
    on: bool,
    pen: Pen,
) -> AnyElement {
    let g = &pen.p.glass;
    let (fill, more) = (rgba(g.track), rgba(g.fill_2));
    let code = SharedString::from(String::from(tint).to_uppercase());
    let button = div()
        .id(id)
        .relative()
        .h(px(46.0))
        .px(px(10.0))
        .flex()
        .items_center()
        .gap(px(10.0))
        .rounded(px(RADIUS))
        .bg(if on { more } else { fill })
        .hover(move |s| s.bg(more))
        .cursor_pointer()
        .on_press(pen.styles(StyleEvent::ColourOf(number)))
        .child(
            div()
                .flex_shrink_0()
                .size(px(22.0))
                .rounded(px(7.0))
                .border_1()
                .border_color(rgba(g.line))
                .bg(tint.rgba()),
        )
        .child(
            div()
                .flex_1()
                .min_w(px(0.0))
                .text_size(px(12.0))
                .line_height(px(16.0))
                .child(div().text_color(rgba(g.ink)).child(name))
                .child(div().text_color(rgba(g.ink_3)).child(code)),
        );
    focusable(button, id, RADIUS, rgba(pen.p.accent_primary)).into_any_element()
}

fn tile(
    name: &str,
    hint: String,
    photo: &Arc<RenderImage>,
    on: bool,
    look: Look,
    pen: Pen,
) -> AnyElement {
    let id = SharedString::from(format!("photo-{name}"));
    let line = rgba(pen.p.glass.ink_3);
    let group = SharedString::from(format!("g-{id}"));
    let ring = div()
        .absolute()
        .inset_0()
        .rounded(px(RADIUS))
        .border_1()
        .border_color(rgba(pen.p.ring))
        .group_hover(group.clone(), move |s| s.border_color(line));
    let tile = div()
        .id(id.clone())
        .group(group)
        .relative()
        .h(px(TILE_H))
        .rounded(px(RADIUS))
        .cursor_pointer()
        .tooltip(crate::ui::tooltip::tooltip(hint))
        .on_press(pen.styles(StyleEvent::Picture(look, true)))
        .child(picture(photo, RADIUS))
        .child(ring)
        .when(on, |tile| tile.child(chosen_line(RADIUS, 2.0, pen)));
    focusable(tile, &id, RADIUS, rgba(pen.p.accent_primary)).into_any_element()
}

fn add_tile(pen: Pen) -> AnyElement {
    let g = &pen.p.glass;
    let more = rgba(g.fill_2);
    let tile = div()
        .id("photo-add")
        .relative()
        .h(px(TILE_H))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(RADIUS))
        .bg(rgba(g.fill))
        .hover(move |s| s.bg(more))
        .cursor_pointer()
        .tooltip(crate::ui::tooltip::tooltip("Choose your own photo"))
        .on_press(pen.styles(StyleEvent::AskOwnPhoto))
        .child(ui_icon("image-plus", 16.0).text_color(rgba(g.ink_2)));
    focusable(tile, "photo-add", RADIUS, rgba(pen.p.accent_primary)).into_any_element()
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

fn row(name: &'static str, control: AnyElement, pen: Pen) -> gpui::Div {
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
