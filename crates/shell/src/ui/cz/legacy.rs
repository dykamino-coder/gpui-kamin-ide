//! The card that offers to remove the old Bridge.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::icon::ui_icon;
use crate::ui::modal::{Modal, ModalAction};
use crate::ui::popover::button::{Kind, button};
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// The card about the old Bridge.
/// It is shown only when the old Bridge is really on this computer.
pub(crate) fn legacy_bridge_card(
    fp: &crate::legacy_bridge::BridgeFootprint,
    // It is being removed.
    busy: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> Option<AnyElement> {
    if !fp.found {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    if fp.squirrel {
        parts.push("installed app");
    }
    if fp.context_menu {
        parts.push("folder “Open with” menu entry");
    }
    if fp.config {
        parts.push("saved config");
    }
    let desc = format!(
        "Found: {}. KaminADE has already imported its projects and sessions — \
you can safely remove the old app.",
        parts.join(", ")
    );
    let tx = tx.clone();
    Some(
        div()
            .flex()
            .items_center()
            .gap(px(m::SPACE_3))
            .max_w(px(740.0))
            .p(px(m::SPACE_3))
            .rounded(px(m::RADIUS_MD))
            .bg(rgba(p.bg_sidebar))
            .border_1()
            .border_color(tint(rgba(p.text_primary), 0.085))
            .child(
                div()
                    .flex_shrink_0()
                    .w(px(32.0))
                    .h(px(32.0))
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(px(m::RADIUS_SM))
                    .child(ui_icon("package", 18.0).text_color(rgba(p.text_muted))),
            )
            .child(
                div()
                    .flex_1()
                    .min_w(px(0.))
                    .child(
                        div()
                            .text_size(px(m::FS_MD))
                            .font_weight(gpui::FontWeight::MEDIUM)
                            .text_color(rgba(p.text_primary))
                            .child("Legacy Electron Bridge detected"),
                    )
                    .child(
                        div()
                            .mt(px(m::SPACE_1))
                            .text_size(px(m::FS_SM))
                            .line_height(px(m::FS_SM * 1.5))
                            .text_color(rgba(p.text_muted))
                            .child(desc),
                    ),
            )
            .child(button(
                "legacy-remove",
                if busy {
                    "Removing…"
                } else {
                    "Remove old Bridge"
                },
                Kind::Red,
                busy,
                p,
                move |_, cx| {
                    cx.stop_propagation();
                    let _ = tx.try_send(ShellEvent::OpenModal(question()));
                },
            ))
            .into_any_element(),
    )
}

/// The sessions are read once more, then the old Bridge goes.
fn question() -> Modal {
    Modal {
        title: "Remove the old Electron Bridge?".into(),
        body: "KaminADE replaces the standalone Electron Bridge. This \
uninstalls the app, deletes its config, and removes its folder “Open with” menu entry.\n\n\
Your sessions are re-imported into KaminADE first, so nothing is lost."
            .into(),
        confirm_label: "Remove it".into(),
        cancel_label: Some("Keep it".into()),
        danger: true,
        ..Modal::of(ModalAction::RemoveLegacyBridge)
    }
}
