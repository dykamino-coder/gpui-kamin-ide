//! The button of the Zen mode: an enso, the circle of one brush stroke. The
//! stroke is drawn when the mode is switched on.

use crate::colors::rgba;
use crate::events::ZenEvent;
use crate::host_link::ShellEvent;
use crate::probe::registry::probe_area;
use crate::ui::activate::Activate;
use crate::ui::follow::Follow;
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::{Ground, Strip};
use gpui::prelude::*;
use gpui::{
    AnyElement, Bounds, Context, PathBuilder, Pixels, Point, Rgba, SharedString, Window, canvas,
    div, point, px,
};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;
use std::time::Instant;

const ICON: f32 = 18.0;
const DRAWN_IN: f32 = 0.46;

/// One of the row at the right of the strip; `strip` is their common highlight.
/// The mode is on: the button is filled.
pub(crate) fn zen_button(
    on: bool,
    tx: &Sender<ShellEvent>,
    strip: Strip,
    p: &Palette,
) -> AnyElement {
    const ID: &str = "zen-toggle";
    let (ink, bright) = if on {
        (rgba(p.pill_ink), rgba(p.pill_ink))
    } else {
        (rgba(p.text_secondary), rgba(p.text_primary))
    };
    let ground = if on {
        Ground::Own
    } else {
        Ground::Hover(rgba(p.raise))
    };
    let tx = tx.clone();
    let button = div()
        .id(ID)
        .group(ID)
        .occlude() // the strip under it moves the window
        .relative()
        .child(probe_area(ID))
        .flex_shrink_0()
        .h(px(m::ICON_BUTTON_TITLEBAR))
        .px(px(11.0))
        .gap(px(7.0))
        .flex()
        .items_center()
        .rounded(px(m::RADIUS_ITEM))
        .cursor_pointer()
        .when(on, |button| button.bg(rgba(p.pill)))
        .tooltip(crate::ui::tooltip::tooltip(if on {
            "Back to the panels"
        } else {
            "All open chats side by side"
        }))
        .on_press(move |_, _| {
            let _ = tx.try_send(ShellEvent::Zen(ZenEvent::Toggle));
        });
    let button = strip
        .cell(button, ID, ground)
        .child(if on {
            // Drawn stroke by stroke when the mode begins.
            let begin = move || Enso {
                ink,
                since: (!crate::ui::motion::at_once()).then(Instant::now),
            };
            let same = move |enso: &mut Enso| enso.ink = ink;
            crate::ui::ticking::alone("zen-enso", begin, same)
                .size(px(ICON))
                .flex_shrink_0()
                .into_any_element()
        } else {
            ui_icon("enso", ICON)
                .text_color(ink)
                .group_hover(ID, move |s| s.text_color(bright))
                .into_any_element()
        })
        .child(
            div()
                .text_size(px(m::FS_LINE))
                .text_color(ink)
                .follow("name", SharedString::from(ID), bright)
                .child("Zen"),
        );
    crate::ui::focus_ring::focusable(button, "tb:zen", m::RADIUS_ITEM, rgba(p.accent_primary))
        .into_any_element()
}
/// A button of the program in the head of a chat.
pub(crate) fn head_button(
    id: String,
    icon: &'static str,
    tip: &'static str,
    side: f32,
    act: impl Fn() + 'static,
    p: &Palette,
) -> AnyElement {
    let (over, bright) = (rgba(p.raise), rgba(p.text_primary));
    let group = SharedString::from(format!("g-{id}"));
    let button = div()
        .id(SharedString::from(id.clone()))
        .group(group.clone())
        .occlude() // under it is the page
        .size(px(side))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(9.0))
        .cursor_pointer()
        .hover(move |s| s.bg(over))
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .on_press(move |_, _| act())
        .child(
            ui_icon(icon, 15.0)
                .text_color(rgba(p.text_secondary))
                .group_hover(group, move |s| s.text_color(bright)),
        );
    crate::ui::focus_ring::focusable(button, &id, 9.0, rgba(p.accent_primary)).into_any_element()
}

struct Enso {
    ink: Rgba,
    /// Being drawn since then.
    since: Option<Instant>,
}

impl Render for Enso {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = (self.since).map_or(1.0, |since| since.elapsed().as_secs_f32() / DRAWN_IN);
        if t >= 1.0 {
            self.since = None;
            return ui_icon("enso", ICON)
                .text_color(self.ink)
                .into_any_element();
        }
        crate::ui::motion::next_frame(window, cx);
        let ink = self.ink;
        // Fast at first, like a brush.
        let share = 1.0 - (1.0 - t).powi(3);
        canvas(
            |_, _, _| {},
            move |area, (), window, _| {
                if let Some(path) = stroke(area, share) {
                    window.paint_path(path, ink);
                }
            },
        )
        .size_full()
        .into_any_element()
    }
}

/// The first `share` of the stroke of `enso.svg`: along a circle that grows a
/// little, thick at first and thin at the end.
fn stroke(area: Bounds<Pixels>, share: f32) -> Option<gpui::Path<Pixels>> {
    const STEPS: usize = 48;
    let at = |s: f32, side: f32| -> Point<Pixels> {
        let angle = (-52.0 + 322.0 * s).to_radians();
        let width = 3.5 - 2.8 * s.powf(1.4);
        let radius = 8.3 + 0.35 * s + side * width / 2.0;
        let scale = area.size.width / 24.0;
        area.origin
            + point(
                scale * (12.0 + radius * angle.cos()),
                scale * (12.0 + radius * angle.sin()),
            )
    };
    let along = |side: f32| (0..=STEPS).map(move |i| at(share * i as f32 / STEPS as f32, side));
    let mut path = PathBuilder::fill();
    path.move_to(at(0.0, 1.0));
    let (outer, inner): (Vec<_>, Vec<_>) = (along(1.0).collect(), along(-1.0).collect());
    for to in outer.into_iter().skip(1).chain(inner.into_iter().rev()) {
        path.line_to(to);
    }
    path.close();
    path.build().ok()
}
