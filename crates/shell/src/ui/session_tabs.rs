//! The tabs of the open chats at the top of the window.

use crate::ui::tabs::chip::CHIP_GAP;
use crate::ui::tabs::chip::CHIP_MIN_W;
use crate::ui::tabs::chip::CHIP_W;
use crate::ui::tabs::chip::chip;
use crate::ui::tabs::chip_style::TABS;
use crate::ui::tabs::overflow::overflow_button;
pub use crate::ui::tabs::overflow::{overflow_hidden_ids, tabs_overflow_menu};
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_model::Session;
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

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
/// Слот табов: ВСЕ чипы одного размера (180px); не влезшие уходят под
/// кнопку «N ⌄» с поповером. Активная сессия всегда видима.
pub fn session_tabs(
    sessions: &[Session],
    active_id: Option<&str>,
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
) -> AnyElement {
    // Открытые + sleeping (pinned+closed — призрак, клик реактивирует)
    let open = ordered_chips(sessions, order);

    // Сколько чипов влезает (место под overflow-кнопку при переполнении)
    let total = open.len();
    // Влезаемость считаем по MIN-ширине: до неё чипы сжимает flex
    let usable_w = available_w.max(CHIP_MIN_W);
    let fit_all = (total as f32) * (CHIP_MIN_W + CHIP_GAP) <= usable_w;
    let fit = if fit_all {
        total
    } else {
        (((usable_w - OVERFLOW_W) / (CHIP_MIN_W + CHIP_GAP)).floor() as usize).clamp(1, total)
    };
    // Активная всегда на экране: если она за границей — подтянуть в конец видимых
    let mut visible: Vec<&Session> = open.iter().take(fit).copied().collect();
    let mut hidden: Vec<&Session> = open.iter().skip(fit).copied().collect();
    if let Some(aid) = active_id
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
        .child(TABS.ground())
        .flex()
        .items_center()
        .min_w(px(0.))
        .h_full()
        .overflow_hidden();
    let vis_n = visible.len().max(1) as f32;
    let row_w = available_w - if fit_all { 0.0 } else { OVERFLOW_W };
    let chip_w = (row_w / vis_n - CHIP_GAP).clamp(CHIP_MIN_W, CHIP_W).floor();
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
            i == 0,
            active_id == Some(s.id.as_str()),
            dragging == Some(s.id.as_str()),
            switching == Some(s.id.as_str()),
            chip_w,
            tx,
            p,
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
    row.child(TABS.layer())
        .when(disabled, |el| {
            el.opacity(0.55).child(div().absolute().inset_0().occlude())
        })
        .into_any_element()
}
