//! The picture behind the program: which photo, how blurred, how far back.

use super::{PAD, Pen, View, chosen_line};
use crate::backdrop::{Look, MOST_BLUR, thumbs};
use crate::colors::rgba;
use crate::events::StyleEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::{FocusRing, focusable};
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::Strip;
use crate::ui::pane;
use crate::ui::slider::slider;
use gpui::prelude::*;
use gpui::{AnyElement, ObjectFit, RenderImage, SharedString, div, img, px};
use std::sync::Arc;

const TILE_H: f32 = 45.0;
const RADIUS: f32 = 10.0;

fn picture(photo: &Arc<RenderImage>, radius: f32) -> impl IntoElement {
    img(photo.clone())
        .absolute()
        .inset_0()
        .size_full()
        .rounded(px(radius))
        .object_fit(ObjectFit::Cover)
}

/// A small copy of the photo behind the program.
pub(super) fn shown_photo(view: &View, radius: f32) -> Option<impl IntoElement> {
    let name = &view.look.photo;
    let known = thumbs::built_in().iter().find(|(of, _)| of == name);
    let photo = match known {
        Some((_, photo)) => photo,
        None if *name == view.look.own => view.own_photo?,
        None => return None,
    };
    Some(picture(photo, radius))
}

pub(super) fn photos(view: &View, pen: Pen) -> impl IntoElement {
    let built_in = (thumbs::built_in().iter()).map(|(name, photo)| {
        let hint = name[..1].to_uppercase() + &name[1..];
        tile(name, hint, photo, view, pen)
    });
    let own = (view.own_photo.iter())
        .map(|photo| tile(&view.look.own, "Your photo".into(), photo, view, pen));
    div()
        .flex_shrink_0()
        .px(px(PAD))
        .pt(px(2.0))
        .grid()
        .grid_cols(5)
        .gap(px(8.0))
        .children(built_in.chain(own).collect::<Vec<_>>())
        .child(add_tile(pen))
}

fn tile(name: &str, hint: String, photo: &Arc<RenderImage>, view: &View, pen: Pen) -> AnyElement {
    let on = view.look.photo == name;
    let id = SharedString::from(format!("photo-{name}"));
    let look = Look {
        photo: name.into(),
        ..view.look.clone()
    };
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

pub(super) fn sliders(view: &View, pen: Pen) -> [gpui::Div; 2] {
    let look = view.look;
    let blur = {
        let look = look.clone();
        row(
            "Blur",
            slider("style-blur", look.blur, 8.0..=MOST_BLUR, pen.p, {
                let change = changes(pen);
                move |blur, done, _| {
                    change(
                        Look {
                            blur,
                            ..look.clone()
                        },
                        done,
                    )
                }
            }),
            pen,
        )
    };
    let depth = {
        let look = look.clone();
        row(
            "Depth",
            slider("style-depth", look.depth, 0.0..=100.0, pen.p, {
                let change = changes(pen);
                move |depth, done, _| {
                    change(
                        Look {
                            depth,
                            ..look.clone()
                        },
                        done,
                    )
                }
            }),
            pen,
        )
    };
    [blur.mt(px(8.0)), depth]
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
        .child(item("panels-joined", "Joined", !islands))
        .child(item("panels-islands", "Islands", islands))
        .child(WAYS.layer());
    row("Panels", switch.into_any_element(), pen)
}

fn changes(pen: Pen) -> impl Fn(Look, bool) + 'static {
    let tx = pen.tx.clone();
    move |look, done| {
        let _ = tx.try_send(ShellEvent::Style(StyleEvent::Picture(look, done)));
    }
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
