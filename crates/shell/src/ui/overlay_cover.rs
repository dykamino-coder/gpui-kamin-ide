//! Оверлей закрывает собой то, что под ним (H35).
//!
//! Меню, пикеры, поповеры и модалки лежат слоем поверх страниц CEF. Раньше
//! закрывали страницу лишь те карты, что сами звали `occlude`: клик по пустому
//! месту меню, по скриму модалки или по карте без него доходил и до страницы
//! под ней, а фокус клавиатуры оставался у страницы. Теперь каждый оверлей
//! входит через [`OverlayLayer::child`] (слой главного окна) или [`overlay`]
//! (выпадающие меню, отложенные на месте кнопки): обёртка берёт раскладку
//! самого оверлея, ставит в его границах блокирующий hit-test GPUI и отмечает
//! их в `web::occlusion` для решения о фокусе. Обычный `gpui::deferred` для
//! оверлея не годится — это проверяет тест ниже.

use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, Div, ElementId, GlobalElementId, HitboxBehavior, InspectorElementId,
    LayoutId, Pixels, Window,
};

/// Слой оверлеев главного окна: каждый ребёнок закрывает страницу под собой.
pub(crate) struct OverlayLayer(Div);

impl OverlayLayer {
    /// Корень слоя на кадр: места, закрытые прошлым кадром, забываются.
    pub(crate) fn new(root: Div) -> Self {
        crate::web::begin_overlay_frame();
        Self(root)
    }

    /// Оверлей в слое: нажатия в его границах достаются ему, а не странице.
    pub(crate) fn child(self, overlay: impl IntoElement) -> Self {
        Self(self.0.child(Cover(overlay.into_any_element())))
    }

    /// Подсказка: не перехватывает нажатий, как `title` в браузере.
    pub(crate) fn hint(self, hint: impl IntoElement) -> Self {
        Self(self.0.child(hint))
    }

    pub(crate) fn into_div(self) -> Div {
        self.0
    }
}

/// Оверлей вне слоя главного окна (выпадающее меню кнопки): рисуется поверх
/// дерева с приоритетом `priority` и закрывает страницу под собой.
pub(crate) fn overlay(menu: impl IntoElement, priority: usize) -> gpui::Deferred {
    defer(Cover(menu.into_any_element()), priority)
}

/// Меню кнопки в координатах окна: перенос родителя не сдвигает карту.
pub(crate) fn window_overlay(menu: impl IntoElement, priority: usize) -> gpui::Deferred {
    defer(
        gpui::anchored()
            .position(gpui::point(gpui::px(0.), gpui::px(0.)))
            .child(Cover(menu.into_any_element())),
        priority,
    )
}

fn defer(menu: impl IntoElement, priority: usize) -> gpui::Deferred {
    gpui::deferred(menu).with_priority(priority)
}

/// Оверлей в своих собственных границах: раскладку не добавляет.
struct Cover(AnyElement);

impl IntoElement for Cover {
    type Element = Self;

    fn into_element(self) -> Self::Element {
        self
    }
}

impl gpui::Element for Cover {
    type RequestLayoutState = ();
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, ()) {
        (self.0.request_layout(window, cx), ())
    }

    fn prepaint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        // До детей: их hit-test ложится поверх и забирает нажатия у обёртки,
        // а всё, что под оверлеем, перестаёт быть «под курсором».
        window.insert_hitbox(bounds, HitboxBehavior::BlockMouse);
        crate::web::cover_overlay(&bounds);
        self.0.prepaint(window, cx);
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        _bounds: Bounds<Pixels>,
        _: &mut (),
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        self.0.paint(window, cx);
    }
}

#[cfg(test)]
mod tests {
    use gpui::prelude::*;
    use gpui::{Context, Modifiers, TestAppContext, Window, div, point, px};
    use std::cell::Cell;
    use std::rc::Rc;

    /// Страница на всё окно и карта меню без собственных обработчиков.
    struct Page(Rc<Cell<u32>>);

    impl Render for Page {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let clicks = self.0.clone();
            let card = div()
                .absolute()
                .left(px(40.))
                .top(px(40.))
                .w(px(100.))
                .h(px(60.));
            let layer = super::OverlayLayer::new(div().absolute().top_0().left_0().size_full())
                .child(card)
                .into_div();
            div()
                .id("page")
                .size_full()
                .on_mouse_down(gpui::MouseButton::Left, move |_, _, _| {
                    clicks.set(clicks.get() + 1);
                })
                .child(gpui::deferred(layer).priority(200))
        }
    }

    #[gpui::test]
    fn host_audit_h35_a_click_on_an_overlay_does_not_reach_the_page(cx: &mut TestAppContext) {
        let clicks = Rc::new(Cell::new(0));
        let page = clicks.clone();
        let (_, cx) = cx.add_window_view(|_, _| Page(page));
        cx.run_until_parked();
        cx.simulate_click(point(px(60.), px(60.)), Modifiers::none());
        assert_eq!(clicks.get(), 0, "the page under a menu card took the click");
        assert!(crate::web::covered_by_overlay(60., 60.));
        cx.simulate_click(point(px(300.), px(300.)), Modifiers::none());
        assert_eq!(clicks.get(), 1, "the page outside the card lost its click");
        assert!(!crate::web::covered_by_overlay(300., 300.));
    }

    /// Оверлей, отложенный голым `gpui::deferred`, снова пропускал бы
    /// нажатия к странице. Голыми остаются только картинки без ввода.
    #[test]
    fn host_audit_h35_every_deferred_overlay_goes_through_the_cover() {
        const PASSIVE: [(&str, usize); 4] = [
            // Описание и тест этого модуля.
            ("ui/overlay_cover.rs", 2),
            // Корень слоя оверлеев: его дети входят через OverlayLayer.
            ("state/overlay_stack.rs", 1),
            // Подсветка цели перетаскивания карточки.
            ("root.rs", 1),
            // Призрак перетаскиваемой плитки идёт за курсором.
            ("state/overlays_main.rs", 1),
        ];
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut stack = vec![root.clone()];
        let mut found = Vec::new();
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    let text = std::fs::read_to_string(&path).unwrap();
                    let n = text.matches(concat!("gpui::", "deferred(")).count();
                    if n > 0 {
                        let rel = path.strip_prefix(&root).unwrap().to_string_lossy();
                        found.push((rel.replace('\\', "/"), n));
                    }
                }
            }
        }
        found.sort();
        let mut want: Vec<(String, usize)> = PASSIVE
            .iter()
            .map(|(f, n)| ((*f).to_string(), *n))
            .collect();
        want.sort();
        assert_eq!(found, want, "an overlay is deferred past `overlay_cover`");
    }
}
