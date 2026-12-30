//! The tiles of the photos and of the ready colours.

use super::{PAD, Pen, View, chosen_line, line_reach};
use crate::backdrop::{Kind, Look, drawn, thumbs};
use crate::colors::rgba;
use crate::events::StyleEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::focusable;
use crate::ui::icon::ui_icon;
use gpui::prelude::*;
use gpui::{AnyElement, ObjectFit, RenderImage, SharedString, canvas, div, img, px};
use std::sync::Arc;

const TILE_H: f32 = 45.0;
pub(super) const RADIUS: f32 = 10.0;
const LINE_GAP: f32 = 2.0;
/// Free above and below the tiles, for the line around the chosen one: what
/// goes over the edge of the form is cut.
pub(super) const ROOM: f32 = line_reach(LINE_GAP);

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

fn tiles() -> gpui::Div {
    div()
        .flex_shrink_0()
        .px(px(PAD))
        .py(px(ROOM))
        .grid()
        .grid_cols(5)
        .gap(px(8.0))
}

pub(super) fn photos(view: &View, pen: Pen) -> impl IntoElement {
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

pub(super) fn ready_tiles(view: &View, pen: Pen) -> impl IntoElement {
    tiles().children(drawn::ready(view.look.kind, view.dark).iter().map(|ready| {
        let look = (view.look).coloured(|colours| colours.copy_from_slice(&ready.colours));
        let on = view.look.colours() == ready.colours;
        tile(ready.name, ready.name.into(), &ready.small, on, look, pen)
    }))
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
        .when(on, |tile| tile.child(chosen_line(RADIUS, LINE_GAP, pen)));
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
