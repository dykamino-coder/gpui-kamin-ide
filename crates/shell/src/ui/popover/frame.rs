//! Каркас поповера: якорь под триггером, рамка, строки-переключатели.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::icon::codicon;
use crate::ui::layout_popover::CHECK;
use crate::ui::layout_popover::POP_W;
use crate::ui::panel_placeholder::{SlotIcon, slot_glyph_small};
use crate::ui::{activate::Activate, focus_ring::FocusRing};
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// Коробка всех меню и поповеров: столбец, отступ, фон, рамка и тень.
pub fn menu_box(menu: gpui::Stateful<gpui::Div>, p: &Palette) -> gpui::Stateful<gpui::Div> {
    menu.flex()
        .flex_col()
        .p(px(m::SPACE_1))
        .rounded(px(m::RADIUS_MD))
        .bg(rgba(p.bg_surface))
        .border_1()
        .border_color(tint(rgba(p.text_primary), 0.06))
        .shadow(crate::ui::shadows::dropdown())
}

pub fn popover_frame(
    id: &'static str,
    trigger: &'static str,
    vw: f32,
    vh: f32,
    p: &Palette,
) -> gpui::Stateful<gpui::Div> {
    let anchor = crate::probe::registry::bounds_of(trigger).unwrap_or([vw, 0.0, 0.0, 42.0]);
    let frame = super::placement::fit(
        anchor,
        [POP_W, 480.0],
        [vw, vh],
        super::placement::Side::Below,
        6.0,
    );
    div()
        .id(id)
        .occlude()
        .map(|d| frame.apply(d, [0.0; 2]))
        .map(|d| menu_box(d, p))
        .gap(px(1.0))
        // Диагностическая коробка слоя; якорем остаётся кнопка.
        .child(crate::probe::registry::probe_area(id))
}
#[allow(clippy::too_many_arguments)]
pub fn toggle_row(
    id: &'static str,
    slot: SlotIcon,
    label: &'static str,
    on: bool,
    disabled: bool,
    hint: Option<&'static str>,
    ev: ShellEvent,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    // .menuItem: gap space-2, padding space-2/space-3, text-primary, fs-sm,
    // hover text-primary 10%; слева .check 16x16 r3 (on: accent + галка).
    let hover_bg = tint(rgba(p.text_primary), 0.10);
    let tx = tx.clone();
    let effective_on = on && !disabled;
    let checkbox = {
        let mut cb = div()
            .w(px(16.0))
            .h(px(16.0))
            .flex_shrink_0()
            .flex()
            .items_center()
            .justify_center()
            .rounded(px(3.0))
            .border_1();
        if effective_on {
            cb = cb
                .bg(rgba(p.accent_primary))
                .border_color(rgba(p.accent_primary))
                .child(codicon(CHECK, 12.0).text_color(rgba(p.accent_action_fg)));
        } else {
            cb = cb.border_color(tint(rgba(p.text_muted), 0.6));
        }
        cb
    };
    let mut row = div()
        .id(id)
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(m::SPACE_2))
        .px(px(m::SPACE_3))
        .py(px(m::SPACE_2))
        .rounded(px(m::RADIUS_SM))
        .text_size(px(m::FS_SM))
        .text_color(rgba(if disabled {
            p.text_muted
        } else {
            p.text_primary
        }))
        .child(checkbox)
        .child(
            div()
                .flex_shrink_0()
                .text_color(rgba(p.text_muted))
                .when(disabled, |d| d.opacity(0.4))
                .child(slot_glyph_small(slot, p)),
        )
        .child(div().flex_1().child(label));
    if disabled {
        // `.menuItem[disabled] { cursor: not-allowed }` — курсор задаётся
        // именно у отключённой строки
        row = row.cursor(gpui::CursorStyle::OperationNotAllowed);
        if let Some(h) = hint {
            // .itemHint: text-disabled (без opacity)
            row = row.child(
                div()
                    .text_size(px(m::FS_XS))
                    .text_color(rgba(p.text_disabled))
                    .child(h),
            );
        }
    } else {
        row = row
            .cursor_pointer()
            .hover(move |st| st.bg(hover_bg))
            .on_press(move |_, cx| {
                cx.stop_propagation(); // поповер не закрывается на toggle
                let _ = tx.try_send(ev.clone());
            });
    }
    if disabled {
        row.into_any_element()
    } else {
        row.focus_ring(id, m::RADIUS_SM, rgba(p.accent_primary))
            .into_any_element()
    }
}
/// Строка заголовка меню панели: подпись и кнопка справа.
pub fn menu_head(title: &'static str, p: &Palette) -> gpui::Div {
    div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .justify_between()
        .px(px(m::SPACE_3))
        .py(px(m::SPACE_1))
        .text_size(px(m::FS_XS))
        .letter_spacing(px(m::FS_XS * 0.04))
        .text_color(rgba(p.text_muted))
        .child(title)
}
/// The height of a menu of `rows` rows under a head; `button` is the side of
/// the button in the head and `icon` the side of the icon of a row.
pub fn menu_height(button: f32, rows: usize, icon: f32) -> f32 {
    let line = |side: f32, text: f32| side.max(text * 1.169);
    let edge = m::SPACE_1 + 1.0;
    let head = m::SPACE_1 * 2.0 + line(button, m::FS_XS);
    // One pixel stands above every row.
    let row = m::SPACE_2 * 2.0 + line(icon, m::FS_SM) + 1.0;
    edge * 2.0 + head + row * rows as f32
}
/// .menuLabel: заголовок секции (uppercase, fs-xs, muted).
pub fn menu_label(text: &'static str, p: &Palette) -> AnyElement {
    div()
        .flex_shrink_0()
        .px(px(m::SPACE_3))
        .py(px(m::SPACE_1))
        .text_size(px(m::FS_XS))
        // `letter-spacing: 0.04em` (`LayoutToggles.module.css:60`)
        .letter_spacing(px(m::FS_XS * 0.04))
        .text_color(rgba(p.text_muted))
        .child(text.to_uppercase())
        .into_any_element()
}
/// .menuItem секции Layouts: codicon + label, метрика как у toggle_row.
pub fn menu_item(
    id: &'static str,
    glyph: &'static str,
    label: &'static str,
    ev: ShellEvent,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let tx = tx.clone();
    let hover_bg = tint(rgba(p.text_primary), 0.10);
    div()
        .id(id)
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(m::SPACE_2))
        .px(px(m::SPACE_3))
        .py(px(m::SPACE_2))
        .rounded(px(m::RADIUS_SM))
        .text_size(px(m::FS_SM))
        .text_color(rgba(p.text_primary))
        .cursor_pointer()
        .hover(move |st| st.bg(hover_bg))
        .on_press(move |_, cx| {
            cx.stop_propagation();
            let _ = tx.try_send(ev.clone());
        })
        // `.itemIcon` своего font-size не задаёт → каскад отдаёт базовые
        // `.codicon { font-size: 16px }` (skeleton.css:2), а не 12
        .child(codicon(glyph, 16.0).text_color(rgba(p.text_muted)))
        .child(label)
        .focus_ring(id, m::RADIUS_SM, rgba(p.accent_primary))
        .into_any_element()
}
