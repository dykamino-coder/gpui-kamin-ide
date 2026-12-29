//! The tabs of the open chats at the top of the window.

use crate::ui::tabs::chip::CHIP_GAP;
use crate::ui::tabs::chip::CHIP_MIN_W;
use crate::ui::tabs::chip::CHIP_W;
use crate::ui::tabs::chip::chip;
use crate::ui::tabs::chip_action::RESERVED;
pub(crate) use crate::ui::tabs::names::TabNames;
use crate::ui::tabs::overflow::overflow_button;
pub(crate) use crate::ui::tabs::overflow::{overflow_hidden_ids, tabs_overflow_menu};
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_model::{Session, SessionsSnapshot};
use kamin_theme::Palette;

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;

/// The place of the button with the number of the hidden tabs.
const OVERFLOW_W: f32 = 56.0;

pub(crate) type Tx = smol::channel::Sender<ShellEvent>;

/// Чипы в порядке отображения: пользовательский order (drag-reorder)
/// поверх базовой сортировки по created_at; неизвестные id — в конец.
/// Порядок оригинала (`signals/sessions.ts::openSessions`): sleeping
/// (закреплённые, но НЕ открытые) — СЛЕВА, активные — СПРАВА у «+»;
/// внутри групп стабильный порядок.
///
/// База — ВРЕМЯ СОЗДАНИЯ, как в оригинале («stable creation order»).
/// Стояло `last_opened` — выбор сессии обновлял её время, и табы менялись
/// местами при каждом переключении (жалоба со скриншотом). Группировка по
/// `open` стабильна: флаг меняется только явным connect/disconnect.
pub fn ordered_chips<'a>(sessions: &'a [Session], order: &[String]) -> Vec<&'a Session> {
    let mut open: Vec<&Session> = sessions.iter().filter(|s| s.open || s.pinned).collect();
    open.sort_by(|a, b| a.created_at.total_cmp(&b.created_at));
    let pos = |s: &Session| order.iter().position(|id| *id == s.id);
    open.sort_by(|a, b| match (pos(a), pos(b)) {
        (Some(x), Some(y)) => x.cmp(&y),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => std::cmp::Ordering::Equal, // stable → created_at
    });
    open.sort_by_key(|s| s.open); // sleeping (false) слева, активные справа
    open
}

/// Share room for text. A persistent plug uses the same space as it does on
/// hover, but must not take it out of the chosen name. Keep the overflow
/// threshold independent of selection. At most half a button comes from
/// any single neighbour on very narrow strips.
fn tab_widths(row: f32, count: usize, has_plug: bool) -> (f32, f32) {
    let n = count.max(1) as f32;
    let budget = row - CHIP_GAP * n;
    if !has_plug || count < 2 {
        let equal = (budget / n).clamp(CHIP_MIN_W, CHIP_W).floor();
        return (equal, equal);
    }
    let plain = ((budget - RESERVED) / n)
        .clamp(CHIP_MIN_W - RESERVED / 2.0, CHIP_W)
        .floor();
    let chosen = (budget - plain * (n - 1.0)).min(plain + RESERVED);
    (plain, chosen)
}

/// A strip too narrow for a single chip keeps the entire list in the menu.
fn slots(total: usize, width: f32) -> usize {
    let tab = CHIP_MIN_W + CHIP_GAP;
    if total as f32 * tab <= width {
        total
    } else {
        ((width - OVERFLOW_W) / tab).floor() as usize
    }
}

/// Keep the current chat in the strip and offer the rest in the overflow menu.
#[allow(clippy::too_many_arguments)]
pub fn session_tabs(
    snapshot: &SessionsSnapshot,
    order: &[String],
    drag_over: Option<&str>,
    dragging: Option<&str>,
    switching: Option<&str>,
    available_w: f32,
    overflow_open: bool,
    disabled: bool,
    on_toggle_overflow: impl Fn(f32, f32) + 'static,
    tx: &Tx,
    p: &Palette,
    window: &mut gpui::Window,
) -> AnyElement {
    // Открытые + sleeping (pinned+closed — призрак, клик реактивирует)
    let active_id = snapshot.active_session_id.as_deref();
    let open = ordered_chips(&snapshot.sessions, order);
    let names = TabNames::new(snapshot);

    // Сколько чипов влезает (место под overflow-кнопку при переполнении)
    let total = open.len();
    let fit = slots(total, available_w);
    let fit_all = fit == total;
    // Активная всегда на экране: если она за границей — подтянуть в конец видимых
    let mut visible: Vec<&Session> = open.iter().take(fit).copied().collect();
    let mut hidden: Vec<&Session> = open.iter().skip(fit).copied().collect();
    if fit > 0
        && let Some(aid) = active_id
        && !visible.iter().any(|s| s.id == aid)
        && let Some(pos) = hidden.iter().position(|s| s.id == aid)
    {
        let active = hidden.remove(pos);
        if let Some(last) = visible.pop() {
            hidden.insert(0, last);
        }
        visible.push(active);
    }

    let mut row = div()
        .relative()
        // Досье 18 — сам СТРИП; `tabs-slot` это слот титлбара,
        // и общий регион давал им один кроп
        .child(crate::probe::registry::probe_area("session-strip"))
        .flex()
        .items_center()
        .min_w(px(0.))
        .h_full()
        .overflow_hidden();
    let row_w = available_w - if fit_all { 0.0 } else { OVERFLOW_W };
    let has_plug = visible
        .iter()
        .any(|s| s.open && active_id == Some(s.id.as_str()));
    let (plain, chosen) = tab_widths(row_w, visible.len(), has_plug);
    for (i, s) in visible.into_iter().enumerate() {
        // .dropBar: отдельная полоса 2×22 r1 accent + glow ПЕРЕД целью
        // вставки
        if drag_over == Some(s.id.as_str()) {
            row = row.child(
                div()
                    .w(px(2.0))
                    .h(px(22.0))
                    .mx(px(1.0))
                    .flex_shrink_0()
                    .rounded(px(1.0))
                    .bg(rgba(p.accent_primary))
                    .shadow(vec![gpui::BoxShadow {
                        color: tint(rgba(p.accent_primary), 0.6).into(),
                        offset: gpui::point(px(0.), px(0.)),
                        blur_radius: px(4.),
                        spread_radius: px(0.),
                        inset: false,
                    }]),
            );
        }
        row = row.child(chip(
            s,
            names.title(s),
            i == 0,
            active_id == Some(s.id.as_str()),
            dragging == Some(s.id.as_str()),
            switching == Some(s.id.as_str()),
            if active_id == Some(s.id.as_str()) {
                chosen
            } else {
                plain
            },
            tx,
            p,
            window,
        ));
    }
    // Публикуем скрытых для overlay-меню (рисуется в overlay-окне —
    // main-дропдаун уходил ПОД wv2-чайлд чата)
    *overflow_hidden_ids().lock().unwrap() = hidden.iter().map(|s| s.id.clone()).collect();
    if !hidden.is_empty() {
        row = row.child(overflow_button(
            &hidden,
            overflow_open,
            on_toggle_overflow,
            p,
        ));
    }
    row.when(disabled, |el| {
        el.opacity(0.55).child(div().absolute().inset_0().occlude())
    })
    .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overflow_can_hold_every_tab_including_the_active_one() {
        for count in 1..=20 {
            assert_eq!(slots(count, 0.0), 0);
            assert_eq!(slots(count, OVERFLOW_W), 0);
            assert_eq!(slots(count, OVERFLOW_W + CHIP_MIN_W + CHIP_GAP), 1);
        }
    }

    #[test]
    fn selected_chat_keeps_room_for_its_title_without_hiding_a_neighbour() {
        for count in 2..=20 {
            let n = count as f32;
            for extra in [0.0, 1.5, 50.0, 999.0] {
                let row = n * (CHIP_MIN_W + CHIP_GAP) + extra;
                let (other, active) = tab_widths(row, count, true);
                assert_eq!(active - RESERVED, other);
                assert!(other * (n - 1.0) + active + CHIP_GAP * n <= row);
                let (a, b) = tab_widths(row, count, false);
                assert_eq!(a, b);
            }
        }
    }
}
