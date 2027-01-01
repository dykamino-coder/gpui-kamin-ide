//! The button of the Zen mode: an enso, the circle of one brush stroke. The
//! stroke is drawn when the mode is switched on.

use crate::colors::{rgba, tint};
use crate::events::ZenEvent;
use crate::host_link::ShellEvent;
use crate::ui::follow::Follow;
use crate::ui::icon::ui_icon;
use crate::ui::motion::blend;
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
/// Two signs as wide as the other buttons of the row.
pub(super) const SWITCH_W: f32 = 2.0 * m::ICON_BUTTON_TITLEBAR;

/// One of the row at the right of the strip; `strip` is their common highlight.
/// The mode is on: the button is filled. `out`: how far the switch beside it has
/// come; the fill and the corners between them go with it. `named`: there is
/// room for the word.
fn zen_button(
    (on, out): (bool, f32),
    named: bool,
    tx: &Sender<ShellEvent>,
    strip: Strip,
    p: &Palette,
) -> AnyElement {
    const ID: &str = "zen-toggle";
    let (filled, pill_ink) = (rgba(p.pill), rgba(p.pill_ink));
    let ink = blend(rgba(p.text_secondary), pill_ink, out);
    let bright = blend(rgba(p.text_primary), pill_ink, out);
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
    let filled = (on || out > 0.0).then(|| tint(filled, filled.a * out));
    let inner = px(m::RADIUS_ITEM * (1.0 - out));
    let button = strip_button(ID, tip, named, filled, Some(strip), p, toggle)
        .rounded_l(inner)
        .child(if on {
            // On restore the Chat/Console switch is already open.
            let begin = move || Enso {
                ink,
                since: (out < 1.0 && !crate::ui::motion::at_once()).then(Instant::now),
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

/// The button of the mode and the switch between its two views are one block. The
/// switch slides out of the button to the left and goes back into it. It hangs on
/// the button and takes no room in the row, whose buttons stay where they are; the
/// tabs make way for it (`switch_room`).
pub(super) fn zen_block(
    state: &crate::ui::titlebar::TitlebarState,
    strip: Strip,
    p: &Palette,
) -> AnyElement {
    let out = state.switch_out;
    let switch = (out > 0.0).then(|| {
        let raise = rgba(p.raise);
        // One outline for both: between them there is no corner and no gap.
        let ground = div()
            .absolute()
            .top_0()
            .bottom_0()
            .left(px(-out * SWITCH_W))
            .right_0()
            .rounded(px(m::RADIUS_ITEM))
            .bg(tint(raise, raise.a * out));
        let views = div()
            .absolute()
            .top_0()
            .left(px((1.0 - out) * SWITCH_W))
            .w(px(SWITCH_W))
            .h_full()
            .flex()
            .child(view(state, false, p))
            .child(view(state, true, p));
        let place = div()
            .absolute()
            .top_0()
            .bottom_0()
            .left(px(-SWITCH_W))
            .w(px(SWITCH_W))
            .when(out < 1.0, |place| place.overflow_hidden())
            .child(views);
        [ground, place]
    });
    div()
        .relative()
        .flex_shrink_0()
        .children(switch.into_iter().flatten())
        .child(zen_button(
            (state.zen_wanted, out),
            state.named_tools,
            &state.tx,
            strip,
            p,
        ))
        .into_any_element()
}

/// What the tabs leave free for the switch, in whole points.
pub(super) fn switch_room(out: f32) -> f32 {
    (SWITCH_W * out).ceil()
}

/// Chat or Console: a sign, the words are in its tooltip.
fn view(state: &crate::ui::titlebar::TitlebarState, console: bool, p: &Palette) -> AnyElement {
    use crate::probe::registry::probe_area;
    use crate::ui::activate::Activate;
    use crate::ui::focus_ring::FocusRing;

    let (id, icon, tip) = if console {
        ("zen-console", "terminal", "Show all consoles")
    } else {
        ("zen-chat", "message-square", "Show all chats")
    };
    let tx = state.tx.clone();
    let selected = state.zen_console == console;
    let bright = rgba(p.text_primary);
    let ink = if selected { bright } else { rgba(p.text_muted) };
    div()
        .id(id)
        .group(id)
        .relative()
        .occlude()
        .flex()
        .flex_shrink_0()
        .items_center()
        .justify_center()
        .w(px(m::ICON_BUTTON_TITLEBAR))
        .h_full()
        .cursor_pointer()
        .when(!console, |end| end.rounded_l(px(m::RADIUS_ITEM)))
        .when(selected, |view| view.bg(rgba(p.bg_surface_hover)))
        .child(probe_area(id))
        .child(
            ui_icon(icon, 16.0)
                .text_color(ink)
                .group_hover(id, move |s| s.text_color(bright)),
        )
        .focus_ring(id, m::RADIUS_ITEM, rgba(p.accent_primary))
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
