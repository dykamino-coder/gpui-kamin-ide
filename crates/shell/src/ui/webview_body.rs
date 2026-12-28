//! Тело вебвью-панелей: курсор, проброс ввода, динамические вью.

use crate::host_link::ShellEvent;
use gpui::prelude::*;
use gpui::{AnyElement, IntoElement, div, px};
use kamin_theme::Palette;
/// Гап-обёртка колонки/карты: 4px ТОЛЬКО по горизонтали → 8px между
/// соседями, 4px у краёв окна (эмуляция `.body { gap: 8px; padding: 0 4px }`).
/// Вертикального паддинга у оригинала НЕТ: карты вплотную к титлбару и
/// статус-бару, шов между стопками закрывает ручка.
/// min 0 — иначе min-content контента (длинные имена) распирает flex-item
/// и выталкивает соседей (rail) за окно.
pub(crate) fn gap_wrap(el: impl IntoElement) -> AnyElement {
    div()
        .size_full()
        .min_w(px(0.))
        .min_h(px(0.))
        .overflow_hidden()
        .px(px(4.0))
        .child(el)
        .into_any_element()
}

/// The corners of what fills a panel under its head.
pub(crate) fn under_head() -> gpui::Corners<gpui::Pixels> {
    let round = px(kamin_metrics::RADIUS_PANEL_BODY);
    gpui::Corners {
        bottom_left: round,
        bottom_right: round,
        ..gpui::Corners::default()
    }
}

/// Covers a page that is loading, switching chats or showing an error.
pub(crate) fn panel_overlay() -> gpui::Div {
    div()
        .absolute()
        .inset_0()
        .rounded_b(px(kamin_metrics::RADIUS_PANEL_BODY))
}

pub fn webview_body_dyn(
    id: String,
    alive: bool,
    has_html: bool,
    placeholder: (&'static str, crate::ui::panel_placeholder::SlotIcon),
    // Ожидание resolve: (секунды, попытка, бюджет исчерпан). None = вью жив.
    load: Option<(u64, u32, bool)>,
    tx: &smol::channel::Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    // Вью моста на CEF: страница живёт в кадре, без дырки в фоне и без
    // отдельного окна.
    #[cfg(windows)]
    if crate::web::enabled() && has_html && alive {
        let sid = id.as_str();
        // Поднимаем вью моста и перечитываем страницу, если стор её обновил.
        crate::web::ensure_html_view(&id);
        return gpui::div()
            .size_full()
            .child(crate::web::web_view(sid, under_head()))
            // Область под именем вью: по ней стенд находит панель, не гадая по
            // раскладке (`scripts/check_chat_ipc.py`).
            .child(crate::probe::registry::probe_area(sid))
            .into_any_element();
    }
    // CEF в процессе не поднялся: скелет «грузится» был бы вечным —
    // объясняем и даём перезапуск.
    if let Some(state) = crate::web::unavailable() {
        let card = crate::ui::web_unavailable::card(state, tx, p);
        return div().relative().size_full().child(card).into_any_element();
    }
    // Вью ещё не поднялся: скелет загрузки, а по исчерпании бюджета resolve —
    // терминальная ошибка с Retry (`WebviewLoadingSkeleton.tsx`). Раньше здесь
    // рисовался плейсхолдер ПУСТОГО слота — «Open new tool or drag-n-drop…»
    // на панели, которая на самом деле грузится.
    // Оригинал (`ContributedContainerBody.tsx:87,139`) показывает скелет, пока
    // НЕТ html; случай «alive, но html ещё не пришёл» падал в плейсхолдер
    // ПУСТОГО слота
    let load = load.or(if has_html { None } else { Some((0, 0, false)) });
    if let Some((secs, tries, exhausted)) = load {
        let body = if exhausted {
            crate::ui::webview_skeleton::load_error(&id, tx, p)
        } else {
            crate::ui::webview_skeleton::skeleton(secs, tries, p)
        };
        return div().relative().size_full().child(body).into_any_element();
    }
    crate::ui::panel_placeholder::panel_placeholder(
        placeholder.0,
        "Open new tool or drag-n-drop tool from other panels",
        placeholder.1,
        p,
    )
}
