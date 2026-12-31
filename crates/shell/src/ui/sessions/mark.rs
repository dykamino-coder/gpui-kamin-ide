//! The mark of a chat: what it is doing, on a ground of its own colour.
//!
//! The list, the tabs and the menu of the hidden tabs show it alike.

use crate::colors::{mix, parse_hex, rgba, tint};
use crate::ui::icon::ui_icon;
use crate::ui::sessions::status_dot::{Activity, WAITING_TIP, bridge_status};
use gpui::prelude::*;
use gpui::{AnyElement, Rgba, SharedString, div, px};
use kamin_metrics::controls::{CHAT_TILE as TILE, CHAT_TILE_RADIUS};
use kamin_model::Session;
use kamin_theme::{Palette, chat};

/// The place of a mark in its row. A tile is wider and stands out of it, so
/// names begin at one line with and without a colour.
pub(crate) const SLOT: f32 = 16.0;

/// The colour that the person gave the chat.
pub(crate) fn own_color(s: &Session, p: &Palette) -> Option<Rgba> {
    let hex = crate::ui::context_menu::resolve_session_color(s.color.as_deref()?);
    Some(parse_hex(hex, rgba(p.accent_primary)))
}

/// `ink` is the colour of the glyph of a chat without a colour.
pub(crate) fn mark(s: &Session, state: Activity<'_>, ink: Rgba, p: &Palette) -> AnyElement {
    sign(s, ink, p, Some(state))
}

pub(crate) fn pin(s: &Session, ink: Rgba, p: &Palette) -> AnyElement {
    sign(s, ink, p, None)
}

fn sign(s: &Session, ink: Rgba, p: &Palette, state: Option<Activity<'_>>) -> AnyElement {
    let pin = state.is_none();
    let own = own_color(s, p);
    let light = kamin_theme::current_is_light();
    let (ink, ground) = match own {
        None => (ink, None),
        Some(c) => {
            let (ink, ground) = tile_colors(c, light);
            (ink, Some(ground))
        }
    };
    let side = if own.is_some() {
        kamin_metrics::FS_TAB
    } else {
        SLOT
    };
    let (glyph, tip): (AnyElement, Option<SharedString>) = if pin {
        (
            ui_icon("pin", if own.is_some() { side } else { 14.0 })
                .text_color(ink)
                .into_any_element(),
            None,
        )
    } else if let Some(Activity::Problem(reason)) = state {
        (alert(SLOT, p), Some(reason.to_owned().into()))
    } else if state == Some(Activity::Waiting) {
        let full = ui_icon("message-square-full", side).text_color(ink);
        (full.into_any_element(), Some(WAITING_TIP.into()))
    } else if state == Some(Activity::Working) {
        let color = if own.is_some() {
            ink
        } else {
            rgba(p.accent_primary)
        };
        (dot(color, 8.0), Some("Working…".into()))
    } else {
        let (tip, share) = match bridge_status(s) {
            Some("connecting") => (Some("Connecting…"), 0.5),
            Some("connected") => (Some("Online"), 1.0),
            Some("disconnected") => (Some("Offline"), 0.6),
            _ => (None, 0.75),
        };
        let color = if own.is_some() {
            // A tile is small: its glyph keeps the full ink
            ink
        } else {
            tint(ink, share)
        };
        let icon = ui_icon("message-square", side).text_color(color);
        (icon.into_any_element(), tip.map(SharedString::from))
    };
    div()
        .id(SharedString::from(format!("smark-{pin}-{}", s.id)))
        .flex_shrink_0()
        .size(px(TILE))
        .mx(px((SLOT - TILE) / 2.0))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(CHAT_TILE_RADIUS))
        .when_some(ground, |el, ground| el.bg(ground))
        .when_some(tip, |el, tip| el.tooltip(crate::ui::tooltip::tooltip(tip)))
        .child(glyph)
        .into_any_element()
}

fn dot(color: Rgba, side: f32) -> AnyElement {
    div()
        .size(px(side))
        .rounded_full()
        .bg(color)
        .into_any_element()
}

/// An exclamation mark on a disc of its own: it is read on a tile of any colour,
/// also of a red one, and without a tile.
pub(crate) fn alert(side: f32, p: &Palette) -> AnyElement {
    let ink = alert_ink(rgba(p.accent_red));
    let unit = side / 16.0;
    let stroke = |high: f32| {
        div()
            .w(px(2.0 * unit))
            .h(px(high * unit))
            .rounded(px(unit))
            .bg(ink)
    };
    div()
        .size(px(side))
        .rounded_full()
        .bg(rgba(p.accent_red))
        .flex()
        .flex_col()
        .items_center()
        .justify_center()
        .gap(px(1.5 * unit))
        .child(stroke(5.5))
        .child(stroke(2.0))
        .into_any_element()
}

/// The red of the dark theme is light, that of the light theme is dark.
fn alert_ink(red: Rgba) -> Rgba {
    let light = 0.3 * red.r + 0.59 * red.g + 0.11 * red.b > 0.5;
    gpui::rgb(if light { 0x1c_0d0d } else { 0xff_ffff })
}

/// Glyph and ground of a tile. On the picture of the dark theme the ground
/// lets it through; everywhere else it is opaque.
fn tile_colors(c: Rgba, light: bool) -> (Rgba, Rgba) {
    let black = rgba(crate::theme_sync::BLACK);
    let white = rgba(crate::theme_sync::WHITE);
    if light {
        (
            mix(c, black, chat::INK_LIGHT),
            mix(c, white, chat::GROUND_LIGHT),
        )
    } else {
        let share = chat::GROUND_DARK;
        let alpha = share + (1.0 - share) * chat::SHADE_DARK;
        (
            mix(c, white, chat::INK_DARK),
            tint(mix(c, black, share / alpha), alpha),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::tile_colors;

    fn luminance(c: gpui::Rgba, under: f32) -> f32 {
        let ch = |v: f32| {
            let v = v * c.a + under * (1.0 - c.a);
            if v <= 0.040_45 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        };
        0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b)
    }

    #[test]
    fn a_mark_is_read_on_a_tile_of_any_colour() {
        for stored in kamin_model::SESSION_COLORS {
            for (light, under) in [(false, 0.2), (true, 0.9)] {
                let hex = crate::ui::ctxmenu::colors::tone(stored, light);
                let c = crate::colors::parse_hex(hex, gpui::rgb(0));
                let (ink, ground) = tile_colors(c, light);
                let (a, b) = (luminance(ink, 0.0), luminance(ground, under));
                let contrast = (a.max(b) + 0.05) / (a.min(b) + 0.05);
                assert!(contrast >= 3.0, "{hex} light={light}: {contrast}");
            }
        }
    }

    #[test]
    fn a_problem_is_read_in_both_themes() {
        for red in [0xff_8080, 0xc9_3636] {
            let red = gpui::rgb(red);
            let (a, b) = (luminance(super::alert_ink(red), 0.0), luminance(red, 0.0));
            let contrast = (a.max(b) + 0.05) / (a.min(b) + 0.05);
            assert!(contrast >= 4.5, "{contrast}");
        }
    }

    struct Pinned;
    impl gpui::Render for Pinned {
        fn render(
            &mut self,
            _: &mut gpui::Window,
            _: &mut gpui::Context<Self>,
        ) -> impl gpui::IntoElement {
            let chat = serde_json::from_value(serde_json::json!({
                "id":"p","projectId":"test","name":"Pinned","open":true,"pinned":true,
                "color":"#567abc","lastOpened":0,"createdAt":0
            }))
            .unwrap();
            super::pin(&chat, gpui::rgb(0), kamin_theme::current_palette())
        }
    }
    #[gpui::test]
    fn a_coloured_pin_paints_the_chat_tile(cx: &mut gpui::TestAppContext) {
        cx.update(crate::startup::configure);
        let (_, cx) = cx.add_window_view(|_, _| Pinned);
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            let ground = tile_colors(gpui::rgb(0x56_7a_bc), kamin_theme::current_is_light()).1;
            assert!(
                window
                    .painted_quads()
                    .iter()
                    .any(|q| q.background.as_solid() == Some(ground.into())
                        && q.bounds.size.width.0 == super::TILE * window.scale_factor())
            );
        });
    }
}
