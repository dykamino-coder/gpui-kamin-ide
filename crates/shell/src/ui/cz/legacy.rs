//! Карточка удаления старого Bridge и её доступность.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// Карточка «Legacy Electron Bridge detected» (`LegacyBridgeCard.module.css`):
/// `.card` — flex-start, gap 12, padding 12, bg-surface, border divider-soft,
/// r-md; `.icon` 32×32 r-sm accent-primary глиф 16; `.title` 13/600;
/// `.desc` 12/1.5 muted; `.remove` — 4/12, border accent-red, текст 12/600
/// accent-red, ховер = красная заливка + #fff.
/// Рендерится ТОЛЬКО когда старый Bridge реально найден на машине.
pub(crate) fn legacy_bridge_card(
    fp: &crate::legacy_bridge::BridgeFootprint,
    // `busy` — удаление уже запущено (`LegacyBridgeCard.tsx:96-99`)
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
        "Found: {}. KaminIDE has already imported its projects and sessions — \
you can safely remove the old app.",
        parts.join(", ")
    );
    let tx = tx.clone();
    Some(
        div()
            .flex()
            .items_start()
            .gap(px(m::SPACE_3))
            .p(px(m::SPACE_3))
            .rounded(px(m::RADIUS_MD))
            .bg(rgba(p.bg_surface))
            .border_1()
            .border_color(tint(rgba(p.text_primary), 0.06))
            .child(
                div()
                    .flex_shrink_0()
                    .w(px(32.0))
                    .h(px(32.0))
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(px(m::RADIUS_SM))
                    .text_color(rgba(p.accent_primary))
                    .child(crate::ui::icon::fa("\u{f187}", 16.0)),
            )
            .child(
                div()
                    .flex_1()
                    .min_w(px(0.))
                    .child(
                        div()
                            .text_size(px(m::FS_MD))
                            .font_weight(gpui::FontWeight::SEMIBOLD)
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
            // `.remove { align-self: center }`: у родителя `items_start`,
            // поэтому центрируем кнопку обёрткой на всю высоту карточки
            // (в нашей версии gpui `self_center()` нет у Stateful)
            .child(
                div().flex().items_center().h_full().flex_shrink_0().child(
                    div()
                        .id("legacy-remove")
                        .when(!busy, |b| {
                            b.hover(move |st| st.bg(rgba(p.accent_red)).text_color(gpui::white()))
                        })
                        .flex_shrink_0()
                        .px(px(m::SPACE_3))
                        .py(px(m::SPACE_1))
                        .rounded(px(m::RADIUS_SM))
                        .border_1()
                        .border_color(rgba(p.accent_red))
                        .text_size(px(m::FS_SM))
                        .font_weight(gpui::FontWeight::SEMIBOLD)
                        .text_color(rgba(p.accent_red))
                        .when(busy, |b| {
                            b.cursor(gpui::CursorStyle::OperationNotAllowed)
                                .opacity(0.5)
                        })
                        .when(!busy, |b| b.cursor_pointer())
                        .on_press(move |_, cx| {
                            cx.stop_propagation();
                            if busy {
                                return;
                            }
                            // Оригинал сначала спрашивает подтверждение (danger),
                            // и лишь потом реимпортит сессии и сносит старый Bridge
                            let _ = tx.try_send(ShellEvent::OpenModal(crate::ui::modal::Modal {
                                title: "Remove the old Electron Bridge?".into(),
                                // `<br><br>` оригинала = пустая строка между
                                // абзацами (LegacyBridgeCard.tsx:44-46)
                                body: "KaminIDE replaces the standalone Electron Bridge. This \
uninstalls the app, deletes its config, and removes its folder “Open with” menu entry.\n\n\
Your sessions are re-imported into KaminIDE first, so nothing is lost."
                                    .into(),
                                confirm_label: "Remove it".into(),
                                cancel_label: Some("Keep it".into()),
                                danger: true,
                                prompt: None,
                                placeholder: None,
                                validate: None,
                                action: crate::ui::modal::ModalAction::RemoveLegacyBridge,
                            }));
                        })
                        .child(if busy {
                            "Removing…"
                        } else {
                            "Remove old Bridge"
                        })
                        .map(|b| {
                            if busy {
                                b.into_any_element()
                            } else {
                                b.focus_ring("legacy-remove", m::RADIUS_SM, rgba(p.accent_primary))
                                    .into_any_element()
                            }
                        }),
                ),
            )
            .into_any_element(),
    )
}
