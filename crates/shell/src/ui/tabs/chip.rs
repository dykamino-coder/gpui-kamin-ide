//! Чип сессии в титлбаре и его кнопка-действие.

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::session_tabs::Tx;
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
    first: bool,
    is_active: bool,
    dragging: bool,
    switching: bool,
    chip_w: f32,
    tx: &Tx,
    p: &Palette,
) -> AnyElement {
    let mut tab = crate::ui::tabs::chip_style::chip_style(s, is_active, first, chip_w, p);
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
    let id = s.id.clone();
    let group: SharedString = format!("chip-{}", s.id).into();
    let leading = crate::ui::tabs::chip_leading::leading(s, p, ink, switching, &group, tx);
    let tab = tab
        .group(group.clone())
        // ЕДИНСТВЕННЫЙ .tooltip на чип: второй вызов = паника gpui
        // (debug_assert «calling tooltip more than once»)
        .tooltip(crate::ui::tooltip::tooltip(if s.pinned && !s.open {
            format!("{} (sleeping — click to reactivate)", s.name)
        } else if switching {
            format!("{} (loading conversation…)", s.name)
        } else if waits_for_person(s) {
            format!("{} — {WAITING_TIP}", s.name)
        } else {
            s.name.clone()
        }))
        .on_keyboard_activate({
            let (tx, id) = (tx.clone(), id.clone());
            move |_, _| {
                let _ = tx.try_send(ShellEvent::ActivateSession(id.clone()));
            }
        })
        // Нажатие = кандидат drag-reorder; активация на mouse-up без движения.
        // stop_propagation ОБЯЗАТЕЛЕН: иначе титлбар начнёт start_window_move
        // (модальный OS-цикл) и съест mouse-move/up драга.
        .on_mouse_down(gpui::MouseButton::Left, {
            let tx = tx.clone();
            let id = id.clone();
            move |e: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                if e.click_count >= 2 {
                    // Dblclick = переименование сессии (как оригинал)
                    let _ = tx.try_send(ShellEvent::BeginRename(id.clone()));
                    return;
                }
                let _ = tx.try_send(ShellEvent::ChipPress(
                    id.clone(),
                    f32::from(e.position.x),
                    f32::from(e.position.y),
                ));
            }
        })
        // Зажатая ЛКМ над чипом → цель вставки reorder
        .on_mouse_move({
            let tx = tx.clone();
            move |e: &gpui::MouseMoveEvent, _, _| {
                if e.pressed_button == Some(gpui::MouseButton::Left) {
                    let _ = tx.try_send(ShellEvent::ChipDragOver(id.clone()));
                }
            }
        })
        // Отпускание НА чипе: occlude() чипа не пропускает up до root —
        // коммитим отсюда (root-обработчик остаётся для up вне чипов)
        .on_mouse_up(gpui::MouseButton::Left, {
            let tx = tx.clone();
            move |_, _, _| {
                let _ = tx.try_send(ShellEvent::PressReleased);
            }
        })
        // RMB → то же контекст-меню, что у строки сайдбара
        .on_mouse_down(gpui::MouseButton::Right, {
            let tx = tx.clone();
            let data = crate::ui::sessions_list::menu_data(s);
            move |e: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                let _ = tx.try_send(ShellEvent::OpenSessionMenu(
                    data.clone(),
                    f32::from(e.position.x),
                    f32::from(e.position.y),
                ));
            }
        })
        .child(
            div()
                .w(px(16.0))
                .h(px(16.0))
                .flex_shrink_0()
                .flex()
                .items_center()
                .justify_center()
                .child(leading),
        )
        .child(
            div()
                .flex_1()
                .min_w(px(0.))
                .overflow_hidden()
                .child(div().w_full().truncate().child(s.name.clone())),
        )
        .when(s.open, |t| {
            t.child(crate::ui::tabs::chip_action::chip_action(
                format!("tabdc-{}", s.id),
                crate::ui::tabs::chip_action::DISCONNECT,
                "Disconnect (free from memory)",
                group,
                p,
                {
                    let id = s.id.clone();
                    let tx = tx.clone();
                    move || {
                        let _ = tx.try_send(ShellEvent::LocalSessionClosed(id.clone()));
                        let id = id.clone();
                        let _ = tx.try_send(ShellEvent::HostRpc(
                            "kamin:sessions:deactivate",
                            vec![serde_json::json!(id)],
                            None,
                        ));
                    }
                },
                // Активный чип: disconnect ВСЕГДА виден (оригинал)
                is_active,
            ))
        });
    #[allow(clippy::let_and_return)]
    crate::ui::focus_ring::focusable(
        tab,
        &format!("chip:{}", s.id),
        m::RADIUS_MD,
        rgba(p.accent_primary),
    )
    .into_any_element()
}
/// The widest a tab gets.
pub(crate) const CHIP_W: f32 = 220.0;
/// The narrowest: about eight letters are read, the rest go to the menu.
pub(crate) const CHIP_MIN_W: f32 = 130.0;
/// Between two tabs.
pub(crate) const CHIP_GAP: f32 = 4.0;
