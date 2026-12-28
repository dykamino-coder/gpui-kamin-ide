//! Оверлеи В ГЛАВНОМ ОКНЕ.
//!
//! Страницы рисует CEF прямо в кадр, поэтому меню, модалки, поповеры и
//! тултипы — весь стек — ложится обычным слоем ПОВЕРХ дерева
//! главного окна: ни синхронизации окон, ни hit-test-сабкласса, ни второй
//! строки в диспетчере задач.
//!
//! Слои те же и в том же порядке, что были в `OverlayWindow::render`:
//! passive (тултипы) → search (палитра/QuickOpen/FiF/symbols) → меню сессий →
//! контекст-меню → пикеры → модалка. Функции слоёв не менялись — они всегда
//! принимали `&RootView` и не знали, в каком окне живут.

use crate::state::model::RootView;
use gpui::prelude::*;
use gpui::{AnyElement, Context, Window, div};

impl RootView {
    /// Слой оверлеев поверх всего дерева главного окна.
    pub(crate) fn overlay_stack(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        // Everything here lies on glass.
        let p = self.theme.on_glass();
        let tx = self.tx.clone();
        // viewport_size отдаёт ЛОГИЧЕСКИЕ px (gpui::Pixels) — делить на
        // масштаб нельзя: слой считал окно в 1.25 раза меньше, и тосты
        // вставали к центру вместо правого-нижнего угла (скрин юзера).
        let vp = window.viewport_size();
        let vw = f32::from(vp.width);
        let vh = f32::from(vp.height);

        // Подпись кнопки под открытым меню не всплывает поверх него; у пунктов
        // самого меню она остаётся.
        let menu_open = !crate::overlay::diag_states::open_overlays(self).is_empty();
        let hint = self.tooltip_live.clone().filter(|(_, spot)| {
            !menu_open || crate::web::covered_by_overlay(spot.pointer[0], spot.pointer[1])
        });

        // Снимки состояний для стендов.
        crate::overlay::diag_states::publish_states(self);

        // Шрифт/метрика как у корня: слой строится отдельным поддеревом.
        let root = div()
            .absolute()
            .top_0()
            .left_0()
            .w(gpui::px(vw))
            .h(gpui::px(vh))
            .font(crate::ui::typo::ui_font())
            .text_color(crate::colors::rgba(p.text_primary))
            .line_height(gpui::relative(1.169));
        // Каждый оверлей слоя закрывает страницу под собой (`ui::overlay_cover`).
        let mut layer = crate::ui::overlay_cover::OverlayLayer::new(root);

        layer = crate::overlay::layers::passive::add_passive(layer, self, p, &tx, vw, vh);
        layer = crate::overlay::layers::search::add_search(layer, self, p, &tx, vh, cx);
        layer = crate::overlay::layers::menus_session::add_menus_session(layer, self, &tx);
        layer = crate::overlay::layers::menus_context::add_menus_context(layer, self, &tx);
        let view = cx.entity();
        layer =
            crate::overlay::layers::pickers::add_pickers(layer, view, self, p, &tx, vh, window, cx);
        let modal_data = self.modal.clone();
        layer = self.add_modal(layer, modal_data, p, &tx, window, cx);
        // Живой тултип — ПОСЛЕДНИМ: подсказки элементов внутри поповеров/меню
        // должны ложиться поверх их карт (раньше жил в passive, первым слоем,
        // и layout-поповер накрывал собственный тултип — скрин юзера).
        if let Some((text, spot)) = hint {
            layer = layer.hint(crate::ui::tooltip::tooltip_box_at(&text, spot, window));
        }

        // deferred: слой рисуется ПОСЛЕ остального дерева — поверх страниц CEF
        // и всего контента.
        gpui::deferred(layer.into_div())
            .priority(200)
            .into_any_element()
    }
}
