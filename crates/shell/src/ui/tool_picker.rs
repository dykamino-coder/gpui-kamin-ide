//! Пикер тулзов слота (ActivityPicker 1:1): поповер min-w 220, bg-surface,
//! заголовок «Tools», по строке на тул реестра (иконка + label + check у
//! pinned). Клик: pinned → unpin (toggle-off), иначе pin (+активация).
//! Открывается «...»-кнопкой стрипа и «Open Tool»-пилюлей плейсхолдера.
//! Рендер — overlay-слой; скрим-закрытие делает main.

use crate::ui::activate::{Activate, centre};
use crate::ui::focus_ring::FocusRing;
pub use crate::ui::tool_picker_items::picker_anchor_id;

use crate::ui::popover::placement::{Side, fit};
use crate::ui::tool_picker_items::{CHECK, PICKER_W, SINGLE, slot_label, tool_icon};
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::activity::{ActivityModel, BUILTIN_ACTIVITIES, PanelSlot};
use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;

/// Makes `button` open the menu of `slot`, beside itself when a key opens it.
pub(crate) fn opener(
    button: gpui::Stateful<gpui::Div>,
    slot: PanelSlot,
    up: bool,
    tx: &Sender<ShellEvent>,
) -> gpui::Stateful<gpui::Div> {
    let anchor = picker_anchor_id(slot);
    let (by_key, by_mouse) = (tx.clone(), tx.clone());
    button
        .relative()
        .child(crate::probe::registry::probe_area(anchor))
        .on_keyboard_activate(move |_, _| {
            let (x, y) = centre(anchor);
            let _ = by_key.try_send(ShellEvent::OpenToolPicker(slot, x, y, up));
        })
        .on_mouse_down(gpui::MouseButton::Left, move |e, _, cx| {
            cx.stop_propagation();
            let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
            let _ = by_mouse.try_send(ShellEvent::OpenToolPicker(slot, x, y, up));
        })
}

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
pub fn tool_picker(
    slot: PanelSlot,
    shown: bool,
    x: f32,
    y: f32,
    up: bool,
    model: &ActivityModel,
    tx: &Sender<ShellEvent>,
    viewport_w: f32,
    viewport_h: f32,
    window: &mut gpui::Window,
    p: &Palette,
) -> AnyElement {
    let pinned: Vec<String> = model.state(slot).pinned.clone();
    // builtin + contributed (view-контейнеры расширений) одним списком
    let mut all: Vec<(String, String, String)> = BUILTIN_ACTIVITIES
        .iter()
        .map(|a| (a.id.to_string(), a.label.to_string(), a.icon.to_string()))
        .collect();
    all.extend(
        crate::activity::dyn_tools_list()
            .into_iter()
            .map(|d| (d.id, d.label, d.icon)),
    );

    // Геометрия меню считается по СОДЕРЖИМОМУ:
    //   шапка   = p 4×2 + рамка 1×2 + (py 4×2 + FS_XS·1.169) + gap 1 ≈ 31.9
    //   строка  = py 8×2 + max(глиф, текст FS_SM·1.169, галка 16)
    //             → 34 у svg-иконки (18) и 32 у codicon (16)
    //   ширина  = px 12×2 + глиф 18 + gap 8 + label [+ gap 8 + галка 16]
    //             + p 4×2 + рамка 2, но НЕ прибавляется к `min-w` 220:
    //             при `box-sizing: border-box` она уже внутри
    const HEAD_H: f32 = 31.9;
    let lh = |fs: f32| fs * 1.169;
    let mut rows_h = 0.0_f32;
    let mut content_w = 0.0_f32;
    for (id, label, icon) in &all {
        let is_svg = crate::ui::activity_bar::phosphor_path(icon).is_some();
        let glyph: f32 = if is_svg { 18.0 } else { 16.0 };
        rows_h += m::SPACE_2 * 2.0 + glyph.max(lh(m::FS_SM)).max(16.0);
        // Правый край строки: галка, замок-метка одиночки или имя панели,
        // где одиночка сейчас живёт
        let tail = if pinned.iter().any(|x| x == id) {
            m::SPACE_2 + 16.0
        } else if crate::activity::is_singleton(id) {
            match model.slot_of(id) {
                Some(home) if home != slot => {
                    m::SPACE_2 + crate::ui::text_fit::measure(slot_label(home), m::FS_XS, window)
                }
                _ => m::SPACE_2 + 12.0,
            }
        } else {
            0.0
        };
        content_w = content_w.max(
            m::SPACE_3 * 2.0
                + glyph
                + m::SPACE_2
                + crate::ui::text_fit::measure(label, m::FS_SM, window)
                + tail,
        );
    }
    // `gap: 1` МЕЖДУ строками: в HEAD_H заложен только один зазор (шапка →
    // первая строка), остальные N−1 забыли — на двенадцати тулах кламп
    // промахивался на 11px
    let est_h = HEAD_H + rows_h + (all.len().saturating_sub(1)) as f32;
    let menu_w = (content_w + m::SPACE_1 * 2.0 + 2.0).max(PICKER_W);
    let anchor =
        crate::probe::registry::bounds_of(picker_anchor_id(slot)).unwrap_or([x, y, 0.0, 0.0]);
    let frame = fit(
        anchor,
        [menu_w, est_h],
        [viewport_w, viewport_h],
        if up { Side::Above } else { Side::Below },
        6.0,
    );

    let mut col = div()
        .id("tool-picker")
        .occlude()
        .map(|d| frame.apply(d, [0.0; 2]))
        .map(|d| crate::ui::popover::frame::menu_box(d, p))
        .gap(px(1.0))
        .child(crate::ui::popover::frame::menu_head("TOOLS", p).children(
            crate::ui::picker_hide::hide_panel_button(slot, shown, tx, p),
        ));

    for (item_id, item_label, item_icon) in all {
        let is_pinned = pinned.contains(&item_id);
        // Тул-одиночка: живёт в одном слоте. Если он уже открыт в ДРУГОЙ
        // панели — строка неактивна, вместо галки написано, где он сейчас.
        let single = crate::activity::is_singleton(&item_id);
        let home = model.slot_of(&item_id);
        let locked = single && home.is_some_and(|h| h != slot);
        let hover_bg = tint(rgba(p.text_primary), 0.10);
        let tx = tx.clone();

        col = col.child(
            div()
                .id(SharedString::from(format!("tp-{item_id}")))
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
                .hover(move |s| s.bg(hover_bg))
                .focus_ring(
                    &format!("tp-{item_id}"),
                    m::RADIUS_SM,
                    rgba(p.accent_primary),
                )
                .on_press(move |_, cx| {
                    cx.stop_propagation();
                    // Одиночка из другой панели ПЕРЕНОСИТСЯ сюда (пропадает
                    // там) — раньше строка была заблокирована (запрос юзера).
                    let ev = if locked {
                        ShellEvent::MoveToolTo(home.unwrap(), item_id.clone(), slot)
                    } else if is_pinned {
                        ShellEvent::UnpinTool(slot, item_id.clone())
                    } else {
                        ShellEvent::PinTool(slot, item_id.clone())
                    };
                    let _ = tx.try_send(ev);
                })
                .child(tool_icon(&item_icon, p))
                // Доля пикселя не хватает — строка не переносится: высота меню
                // посчитана по одной строке.
                .child(div().flex_1().whitespace_nowrap().child(item_label))
                // Пометка одиночки: замок 12 приглушённым — «экземпляр один»
                // Замок — только если тул НЕ закреплён здесь: у запиненной
                // одиночки иначе рисовались И замок, И галка
                .when(single && !locked && !is_pinned, |row| {
                    row.child(crate::ui::icon::codicon(SINGLE, 12.0).text_color(rgba(p.text_muted)))
                })
                // Занят другой панелью — вместо галки её имя
                .when(locked, |row| {
                    row.child(
                        div()
                            .flex_shrink_0()
                            .text_size(px(m::FS_XS))
                            .text_color(rgba(p.text_muted))
                            .child(SharedString::from(slot_label(home.unwrap()))),
                    )
                })
                .when(is_pinned, |row| {
                    row.child(
                        // `.codicon` без переопределений — 16px, цвет наследуется
                        crate::ui::icon::codicon(CHECK, 16.0),
                    )
                }),
        );
    }
    col.into_any_element()
}
