//! The row of colours in the menu of a chat, and how its rows call the host.

use crate::colors::{parse_hex, rgba};
use crate::host_link::ShellEvent;
use crate::ui::context_menu::SessionMenuData;
use crate::ui::ctxmenu::colors::{SESSION_COLORS, resolve_session_color};
use crate::ui::icon::ui_icon;
use crate::ui::{activate::Activate, focus_ring::focusable};
use gpui::prelude::*;
use gpui::{AnyElement, Rgba, Stateful, div, px};
use kamin_theme::Palette;
use serde_json::json;
use smol::channel::Sender;

const SIDE: f32 = 20.0;
const RADIUS: f32 = 7.0;

pub(crate) fn rpc_then_close(
    tx: &Sender<ShellEvent>,
    method: &'static str,
    args: Vec<serde_json::Value>,
) {
    let _ = tx.try_send(ShellEvent::HostRpc(
        method,
        args,
        Some(Box::new(ShellEvent::CloseSessionMenu)),
    ));
}

/// "No colour" and the eight colours a chat can have. The host keeps the dark
/// value of each; the light theme shows its own.
pub(crate) fn colors(s: &SessionMenuData, tx: &Sender<ShellEvent>, p: &Palette) -> AnyElement {
    let chosen = s.color.as_deref();
    let line = rgba(p.glass.ink_3);
    let none = swatch("sw-clear", chosen.is_none(), rgba(p.glass.ink), line)
        .border_color(line)
        .tooltip(crate::ui::tooltip::tooltip("No colour"));
    let mut row = div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(9.0))
        .px(px(10.0))
        .pt(px(6.0))
        .pb(px(4.0))
        .child(pressable(none, "sw-clear", s, None, tx, p));
    for (i, hex) in SESSION_COLORS.into_iter().enumerate() {
        let id = format!("sw-{i}");
        let fill = parse_hex(resolve_session_color(hex), rgba(p.accent_primary));
        let one = swatch(&id, chosen == Some(hex), gpui::rgb(0x17_171b), line)
            .border_color(fill)
            .bg(fill);
        row = row.child(pressable(one, &id, s, Some(hex), tx, p));
    }
    row.into_any_element()
}

fn swatch(id: &str, chosen: bool, ink: Rgba, hover: Rgba) -> Stateful<gpui::Div> {
    div()
        .id(gpui::SharedString::from(id.to_string()))
        .flex_shrink_0()
        .size(px(SIDE))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(RADIUS))
        .border(px(1.5))
        .cursor_pointer()
        .hover(move |s| s.border_color(hover))
        .children(chosen.then(|| ui_icon("check", 13.0).text_color(ink)))
}

fn pressable(
    swatch: Stateful<gpui::Div>,
    id: &str,
    s: &SessionMenuData,
    color: Option<&'static str>,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let (tx, session) = (tx.clone(), s.id.clone());
    let swatch = swatch.on_press(move |_, _| {
        let args = vec![json!(session), json!(color)];
        rpc_then_close(&tx, "kamin:sessions:setColor", args);
    });
    focusable(swatch, id, RADIUS, rgba(p.accent_primary)).into_any_element()
}
