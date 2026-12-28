//! Табы слота: строка таба, плейсхолдер дропа, меню «…».

use crate::activity::{PanelSlot, lookup_any};
use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::activity::gestures::tool_gestures;
use crate::ui::focus_ring::FocusRing;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

const MORE: &str = "\u{ea7c}"; // codicon-more (…)
pub(crate) const FA_CHEVRON_DOWN: &str = "\u{f078}";
/// Таб стрипа: label, active-подсветка, клик = активация,
/// drag_over = цель вставки reorder (accent-полоса слева).
/// Ключ probe-региона таба стрипа: `strip-<slot>-<index>`. Набор мал и
/// стабилен, интернируется один раз.
pub(crate) fn strip_tab_key(slot: PanelSlot, index: usize) -> &'static str {
    crate::activity::intern(&format!("strip-{}-{index}", slot.as_str()))
}
pub(crate) fn tab(
    slot: PanelSlot,
    id: &str,
    index: usize,
    active: bool,
    // `.tabDragging { opacity: .3 }` (`BottomTabBar.module.css:69`)
    is_dragging: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let tab_group = SharedString::from(format!("tab-group-{}-{index}", slot.as_str()));
    // `if (!item) return` — неизвестный id таб НЕ рисует; фантомный «Tool»
    // с шестерёнкой был отсебятиной
    let Some((label, icon)) = lookup_any(id) else {
        return gpui::div().into_any_element();
    };
    // `.tabDragging { opacity: .3 }` — исходный таб гаснет на время драга
    let drag_dim = is_dragging;
    let hover_bg = tint(rgba(p.bg_surface), 0.5);
    let mut t = div()
        .id(SharedString::from(format!("st-{}-{id}", slot.as_str())))
        .flex()
        .items_center()
        .gap(px(6.0))
        .h(px(24.0))
        .px(px(10.0))
        .rounded(px(m::RADIUS_SM))
        .text_size(px(m::FS_LABEL))
        .letter_spacing(px(m::FS_LABEL * 0.02))
        .font_weight(gpui::FontWeight::MEDIUM)
        .text_color(rgba(p.text_secondary))
        .cursor_pointer()
        .group(tab_group.clone())
        // `data-tooltip={item.label}` (`BottomTabBar.tsx:56`) — тултипа
        // у таба не было вовсе
        .tooltip(crate::ui::tooltip::tooltip(label.clone()))
        // `.tabActive:hover` держит accent 16%
        .when(!active, |t| {
            t.hover(move |s| s.bg(hover_bg).text_color(rgba(p.text_primary)))
        })
        // Регион таба — опора позиционного индекса (ширина у табов разная,
        // равномерным шагом её не вычислить)
        .child(crate::probe::registry::probe_area(strip_tab_key(
            slot, index,
        )))
        .child({
            // Иконка тула в табе (оригинал BottomTabBar): phosphor-ассет
            // или codicon по имени из registry
            let icon_color = crate::colors::rgba(if active {
                p.text_primary
            } else {
                p.text_secondary
            });
            // Единый резолв (`ToolIcon`); в стрипе кегль 13.
            // `.tab:hover { color: text-primary }` красит и глиф — цвет
            // прибит аргументом, поэтому через group_hover
            crate::ui::activity_bar::tool_glyph_group_hover(
                &icon,
                13.0,
                13.0,
                icon_color,
                tab_group,
                crate::colors::rgba(p.text_primary),
            )
        })
        .child(
            // `.tabLabel { overflow: hidden; text-overflow: ellipsis }`
            div()
                .min_w(px(0.))
                .overflow_hidden()
                .text_ellipsis()
                .whitespace_nowrap()
                .child(label),
        );
    if active {
        t = t
            .bg(tint(rgba(p.accent_primary), 0.16))
            .text_color(rgba(p.text_primary));
    }
    if drag_dim {
        t = t.opacity(0.3);
    }
    let t = tool_gestures(t, slot, id, index, tx, move |at| {
        crate::probe::registry::bounds_of(strip_tab_key(slot, index))
            .is_some_and(|[left, _, width, _]| f32::from(at.x) > left + width / 2.0)
    });
    t.focus_ring(
        &format!("st:{}:{id}", slot.as_str()),
        m::RADIUS_SM,
        rgba(p.accent_primary),
    )
    .into_any_element()
}
/// «...» пикер-кнопка стрипа («Add or remove items»).
pub(crate) fn dots(slot: PanelSlot, up: bool, tx: &Sender<ShellEvent>, p: &Palette) -> AnyElement {
    let hover_bg = tint(rgba(p.bg_surface), 0.5);
    div()
        .id(SharedString::from(format!("dots-{}", slot.as_str())))
        // `.picker` = 32×32 (высоту стрипа задаёт именно он: 4+32+4 = 40)
        .w(px(32.0))
        .h(px(32.0))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_SM))
        .text_color(rgba(p.text_muted))
        .cursor_pointer()
        .group("strip-dots-group")
        .hover(move |s| s.bg(hover_bg).text_color(rgba(p.text_primary)))
        .tooltip(crate::ui::tooltip::tooltip("Add or remove items"))
        .map(|button| crate::ui::tool_picker::opener(button, slot, up, tx))
        .child(
            crate::ui::icon::codicon(MORE, 18.0)
                .text_color(rgba(p.text_muted))
                .group_hover("strip-dots-group", {
                    let tp = rgba(p.text_primary);
                    move |st| st.text_color(tp)
                }),
        )
        .focus_ring(
            &format!("dots:{}", slot.as_str()),
            m::RADIUS_SM,
            rgba(p.accent_primary),
        )
        .into_any_element()
}
