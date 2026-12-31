//! The row of colours in the menu of a chat, and how its rows call the host.

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::context_menu::SessionMenuData;
use crate::ui::ctxmenu::colors::{menu_colors, resolve_session_color};
use crate::ui::ds::buttons::custom;
use crate::ui::icon::ui_icon;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics::controls::{CHAT_SWATCH, CHAT_TILE_RADIUS};
use kamin_theme::{Palette, chat::check_ink};
use serde_json::json;
use smol::channel::Sender;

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
    let mut row = div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(9.0))
        .px(px(10.0))
        .pt(px(6.0))
        .pb(px(4.0))
        .child(swatch("sw-clear".into(), s, None, tx, p));
    for (i, hex) in menu_colors().enumerate() {
        row = row.child(swatch(format!("sw-{i}"), s, Some(hex), tx, p));
    }
    row.into_any_element()
}

fn swatch(
    id: String,
    s: &SessionMenuData,
    color: Option<&'static str>,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let (tx, session) = (tx.clone(), s.id.clone());
    let chosen = match (s.color.as_deref(), color) {
        (Some(actual), Some(hex)) => actual.eq_ignore_ascii_case(hex),
        (None, None) => true,
        _ => false,
    };
    let fill = color.and_then(|hex| crate::colors::hex_color(resolve_session_color(hex)));
    let ink = rgba(fill.map_or(p.glass.ink, |c| check_ink(p, c)));
    let action = move |_: &mut gpui::Window, _: &mut gpui::App| {
        let args = vec![json!(session), json!(color)];
        rpc_then_close(&tx, "kamin:sessions:setColor", args);
    };
    custom(id, CHAT_TILE_RADIUS, p, action, |face| {
        face.flex_shrink_0()
            .size(px(CHAT_SWATCH))
            .flex()
            .items_center()
            .justify_center()
            .border(px(1.5))
            .border_color(rgba(fill.unwrap_or(p.glass.ink_3)))
            .when_some(fill, |el, c| el.bg(rgba(c)))
            .when(fill.is_none(), |el| {
                el.tooltip(crate::ui::tooltip::tooltip("No colour"))
            })
            .hover(move |s| s.border_color(ink))
            .children(chosen.then(|| ui_icon("check", kamin_metrics::FS_TAB).text_color(ink)))
    })
}
