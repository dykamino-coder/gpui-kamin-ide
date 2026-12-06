//! Правая колонка (RightPanel.tsx): карта + вертикальный activity-rail СПРАВА.
//! Сборка колонки (v-split со своей ручкой) — в root.rs; здесь — card_with_rail.
//! Rail = pinned-плитки activity-модели слота: press → ToolPress (dnd/клик),
//! RMB → меню Hide / Move to (единая механика со стрип-табами).

use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_theme::Palette;

/// Гап-обёртка карты (4px → 8px между соседями, как .body gap);
/// min_w 0 — карта сжимается, rail стоит. Вертикального паддинга НЕТ:
/// у оригинала `.body { padding: 0 var(--space-1) }`, карты вплотную
/// к титлбару/статус-бару (замер: 42.4, а не 47.2).
fn gap_wrap(el: AnyElement) -> AnyElement {
    div()
        .size_full()
        .min_w(px(0.))
        .min_h(px(0.))
        .overflow_hidden()
        // Слева полу-зазор колоночной сетки; СПРАВА 0 — карта вплотную
        // к рейлу (.cardWithBar без gap, ревью ц.1)
        .pl(px(4.0))
        .child(el)
        .into_any_element()
}

/// A right-column row: [gap_wrap(card)][rail]. The rail is built by the
/// caller (`RootView::slot_rail` / `right_rail_stack`) so it can also be shown
/// without a card when the panel is hidden.
pub fn card_with_rail(_p: &Palette, card: AnyElement, rail: AnyElement) -> AnyElement {
    div()
        .flex()
        .size_full()
        .min_w(px(0.))
        .child(gap_wrap(card))
        .child(rail)
        .into_any_element()
}
