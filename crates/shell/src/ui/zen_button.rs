//! The button of the Zen mode: an enso, the circle of one brush stroke. The
//! stroke is drawn when the mode is switched on.

use crate::colors::rgba;
use crate::events::ZenEvent;
use crate::host_link::ShellEvent;
use crate::ui::follow::Follow;
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::Strip;
use crate::ui::titlebar_buttons::strip_button;
use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, Context, PathBuilder, Pixels, Point, Rgba, SharedString, Window,
    canvas, div, point, px,
};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;
use std::time::Instant;

const ICON: f32 = 18.0;
const DRAWN_IN: f32 = 0.46;

/// One of the row at the right of the strip; `strip` is their common highlight.
/// The mode is on: the button is filled. `named`: there is room for the word.
pub(crate) fn zen_button(
    on: bool,
    entering: bool,
    named: bool,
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
    let tip = if on {
        "Back to the panels"
    } else {
        "All open chats side by side"
    };
    let tx = tx.clone();
    let toggle = move |window: &mut Window, cx: &mut App| {
        // The old page is about to leave. Let the window take keystrokes
        // even before the canvas has handled this choice.
        let press = (!on).then(|| {
            let press = crate::web::held::expect();
            crate::web::give_back_keys(window, cx);
            press
        });
        let _ = tx.try_send(ShellEvent::Zen(ZenEvent::Toggle));
        if let Some(press) = press {
            let _ = tx.try_send(ShellEvent::Chosen(press));
        }
    };
    let filled = on.then(|| rgba(p.pill));
    let button = strip_button(ID, tip, named, filled, Some(strip), p, toggle)
        .child(if on {
            // On restore the Chat/Console switch is already open.
            let begin = move || Enso {
                ink,
                since: (entering && !crate::ui::motion::at_once()).then(Instant::now),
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
        .when(named, |button| {
            button.child(
                div()
                    .text_size(px(m::FS_LINE))
                    .text_color(ink)
                    .follow("name", SharedString::from(ID), bright)
                    .child("Zen"),
            )
        });
    crate::ui::focus_ring::focusable(button, "tb:zen", m::RADIUS_ITEM, rgba(p.accent_primary))
        .into_any_element()
}

/// Both positions share the same track as the Style switch. Reserve its whole
/// width even in the middle of a glide, collapsing only when leaving Zen.
pub(super) fn switch(state: &crate::ui::titlebar::TitlebarState, p: &Palette) -> AnyElement {
    use crate::probe::registry::probe_area;
    use crate::ui::activate::Activate;
    use crate::ui::pane;

    const TRACK: Strip = pane::switch_strip("zen-view");
    let named = state.room.zen_labels();
    let (chat, console) = if named { (76.0, 94.0) } else { (36.0, 36.0) };
    let choice = |console, id: &'static str, icon, name: &'static str, width| {
        let tx = state.tx.clone();
        let selected = state.zen_console == console;
        let tip = if console {
            "Show all consoles"
        } else {
            "Show all chats"
        };
        let bright = rgba(p.text_primary);
        let ink = if selected { bright } else { rgba(p.text_muted) };
        pane::switch_cell(TRACK, id.into(), selected, p)
            .relative()
            .occlude()
            .w(px(width))
            .px(px(0.0))
            .gap(px(m::SPACE_1))
            .justify_center()
            .child(probe_area(id))
            .child(ui_icon(icon, 15.0).text_color(ink))
            .when(named, |cell| {
                cell.child(TRACK.label(id.into(), name.into(), bright))
            })
            .tooltip(crate::ui::tooltip::tooltip(tip))
            .on_press(move |window, cx| {
                let show = ShellEvent::Zen(ZenEvent::Console(console));
                if selected {
                    // It shows nothing new and takes the keyboard from nobody.
                    crate::web::keep_page_keys(window);
                    let _ = tx.try_send(show);
                    return;
                }
                // What is typed from now on is for the line this shows.
                let press = crate::web::held::expect();
                crate::web::give_back_keys(window, cx);
                let _ = tx.try_send(show);
                let _ = tx.try_send(ShellEvent::Chosen(press));
            })
    };
    div()
        .flex()
        .min_w(px(0.0))
        .justify_end()
        .overflow_hidden()
        .mr(px(m::SPACE_2 * state.switch_width))
        .w(px(
            (chat + console + 2.0 * pane::SWITCH_INSET) * state.switch_width
        ))
        .opacity(state.switch_width)
        .child(
            pane::switch(TRACK, p)
                .bg(rgba(p.glass.track))
                .child(choice(false, "zen-chat", "message-square", "Chat", chat))
                .child(choice(true, "zen-console", "terminal", "Console", console))
                .child(TRACK.layer()),
        )
        .into_any_element()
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
