//! Табы слота: строка таба, плейсхолдер дропа, меню «…».

use crate::activity::{PanelSlot, lookup_any};
use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::probe::registry::{bounds_of, probe_area};
use crate::ui::activity::{gestures::tool_gestures, glyphs::tool_glyph_group_hover, tile};
use crate::ui::focus_ring::FocusRing;
use crate::ui::pane;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// Таб стрипа: label, active-подсветка, клик = активация,
/// drag_over = цель вставки reorder (accent-полоса слева).
/// Ключ probe-региона таба стрипа: `strip-<slot>-<index>`. Набор мал и
/// стабилен, интернируется один раз.
pub(crate) fn strip_tab_key(slot: PanelSlot, index: usize) -> &'static str {
    crate::activity::intern(&format!("strip-{}-{index}", slot.as_str()))
}
/// The tabs of a slot.
pub(crate) fn strip(slot: PanelSlot) -> crate::ui::motion::glide::Strip {
    pane::tab_strip(&format!("tabs-{}", slot.as_str()))
}

fn side(slot: PanelSlot) -> f32 {
    if slot == PanelSlot::Main { 16.0 } else { 14.0 }
}

/// How wide the tabs `ids` are with all names and with that of the active one.
pub(crate) fn widths(
    slot: PanelSlot,
    ids: &[String],
    active: Option<&String>,
    window: &mut gpui::Window,
) -> [f32; 2] {
    let known = ids.iter().filter_map(|id| Some((id, lookup_any(id)?.0)));
    known.fold([0.0; 2], |[all, one], (id, name)| {
        let gap = if all > 0.0 { pane::TAB_GAP } else { 0.0 };
        let named = pane::named_width(&name, side(slot), window);
        let short = if active == Some(id) {
            named
        } else {
            pane::bare_width(side(slot))
        };
        [all + gap + named, one + gap + short]
    })
}

#[derive(Clone, Copy, Default)]
pub(crate) struct TabLook {
    pub(crate) active: bool,
    /// Without its name.
    pub(crate) tight: bool,
    pub(crate) dragged: bool,
}

pub(crate) fn tab(
    slot: PanelSlot,
    id: &str,
    index: usize,
    look: TabLook,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let TabLook {
        active,
        tight,
        dragged,
    } = look;
    // `if (!item) return` — неизвестный id таб НЕ рисует
    let Some((label, icon)) = lookup_any(id) else {
        return gpui::div().into_any_element();
    };
    let key = SharedString::from(format!("st-{}-{id}", slot.as_str()));
    let bright = rgba(p.text_primary);
    let ink = if active { bright } else { rgba(p.text_muted) };
    let side = side(slot);
    let t = pane::tab(key.clone(), strip(slot), active, p)
        .tooltip(crate::ui::tooltip::tooltip(label.clone()))
        .when(dragged, |t| t.opacity(0.3))
        // Регион таба — опора позиционного индекса (ширина у табов разная,
        // равномерным шагом её не вычислить)
        .child(probe_area(strip_tab_key(slot, index)))
        .child(tool_glyph_group_hover(
            &icon,
            side,
            side,
            ink,
            key.clone(),
            bright,
        ))
        .when(!tight, |t| t.child(pane::label(label, key, active, p)));
    let t = tool_gestures(t, slot, id, index, tx, move |at| {
        bounds_of(strip_tab_key(slot, index))
            .is_some_and(|[left, _, width, _]| f32::from(at.x) > left + width / 2.0)
    });
    t.focus_ring(
        &format!("st:{}:{id}", slot.as_str()),
        m::RADIUS_SM,
        rgba(p.accent_primary),
    )
    .into_any_element()
}
/// «...» пикер-кнопка стрипа («Add or remove items»). In a strip of tiles it is
/// one of them, in the head of a panel a small button.
pub(crate) fn dots(slot: PanelSlot, up: bool, tx: &Sender<ShellEvent>, p: &Palette) -> AnyElement {
    let id = SharedString::from(format!("dots-{}", slot.as_str()));
    let (tip, radius) = ("Add or remove items", m::RADIUS_ITEM);
    let (button, radius) = if slot.has_tabs() {
        let face = pane::face(id.clone(), "ellipsis", pane::BUTTON, pane::Face::InStrip, p);
        let face = strip(slot).cell(
            face,
            id,
            crate::ui::motion::glide::Ground::Hover(rgba(p.raise)),
        );
        (face.tooltip(crate::ui::tooltip::tooltip(tip)), m::RADIUS_SM)
    } else {
        let side = tile::step(slot).0;
        let tile = tile::tile_button(
            id,
            "ellipsis",
            tip.into(),
            side,
            false,
            false,
            tile::strip(slot),
            p,
        );
        (tile, radius)
    };
    crate::ui::tool_picker::opener(button, slot, up, tx)
        .focus_ring(
            &format!("dots:{}", slot.as_str()),
            radius,
            rgba(p.accent_primary),
        )
        .into_any_element()
}
