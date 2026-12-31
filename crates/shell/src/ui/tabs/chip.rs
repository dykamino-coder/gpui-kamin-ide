//! Чип сессии в титлбаре и его кнопка-действие.

use crate::colors::rgba;
use crate::ui::session_tabs::Tx;
use crate::ui::sessions::press::Body;
use crate::ui::sessions::status_dot::{WAITING_TIP, waits_for_person};
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_model::Session;
use kamin_theme::Palette;

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
pub(crate) fn chip(
    s: &Session,
    title: super::names::Title<'_>,
    first: bool,
    is_active: bool,
    dragging: bool,
    switching: bool,
    size: super::widths::Space,
    tx: &Tx,
    p: &Palette,
) -> AnyElement {
    let full = title.to_string();
    let chip_w = size.width;
    let space = super::chip_style::insets(chip_w, size.text, s.open);
    let mut tab = super::chip_style::chip_style(s, is_active, first, chip_w, space, p);
    let ink = rgba(if is_active {
        p.text_primary
    } else {
        p.text_secondary
    });
    // Sleeping (pinned+closed) — призрак: opacity 0.55 + label text-muted
    if s.pinned && !s.open {
        tab = tab.opacity(0.55).text_color(rgba(p.text_muted));
    }
    // .dndDragging: перетаскиваемый чип .4
    if dragging {
        tab = tab.opacity(0.4);
    }
    let group: SharedString = format!("chip-{}", s.id).into();
    let leading = crate::ui::tabs::chip_leading::leading(s, p, ink, switching, &group, tx);
    let tab = crate::ui::sessions::row::selectable(tab, s, tx, Body::Tab)
        .group(group.clone())
        // ЕДИНСТВЕННЫЙ .tooltip на чип: второй вызов = паника gpui
        // (debug_assert «calling tooltip more than once»)
        .tooltip(crate::ui::tooltip::tooltip(if s.pinned && !s.open {
            format!("{full} (sleeping — click to reactivate)")
        } else if switching {
            format!("{full} (loading conversation…)")
        } else if waits_for_person(s) {
            format!("{full} — {WAITING_TIP}")
        } else {
            full
        }))
        .child(
            div()
                .size(px(crate::ui::sessions::mark::SLOT))
                .flex_shrink_0()
                .flex()
                .items_center()
                .justify_center()
                .child(leading),
        )
        .child(title.label(p).mr(px(-space.pull)))
        .when(s.open, |t| {
            t.child(super::chip_action::disconnect(
                &s.id, group, tx, p, "tabdc", !is_active,
            ))
        });
    crate::ui::focus_ring::focusable(
        tab,
        &format!("chip:{}", s.id),
        m::RADIUS_MD,
        rgba(p.accent_primary),
    )
    .into_any_element()
}
/// The usual maximum, unless a longer title can use the room.
pub(crate) const CHIP_W: f32 = 220.0;
/// The slot budget for overflow, before sharing room between titles.
pub(crate) const CHIP_MIN_W: f32 = 130.0;
/// Between two tabs.
pub(crate) const CHIP_GAP: f32 = 4.0;
