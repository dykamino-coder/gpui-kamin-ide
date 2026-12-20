//! Проверка корневого меню тула и каскада при тесном окне.
use gpui::{Context, Render, TestAppContext, div, prelude::*, px};

struct Fixture;
impl Render for Fixture {
    fn render(&mut self, window: &mut gpui::Window, _: &mut Context<Self>) -> impl IntoElement {
        let vw = f32::from(window.viewport_size().width);
        let vh = f32::from(window.viewport_size().height);
        let (tx, _) = smol::channel::unbounded();
        div().size_full().child(super::tool_menu::tool_tab_menu(
            crate::activity::PanelSlot::Sidebar,
            "explorer".into(),
            vw - 20.,
            vh / 2.,
            true,
            vw,
            vh,
            &tx,
            kamin_theme::ThemeKind::Dark.palette(),
        ))
    }
}

#[gpui::test]
fn tool_menu_and_cascade_fit_short_and_narrow_windows(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (_, mut visual) = cx.add_window_view(|_, _| Fixture);
    for [w, h] in [[640., 120.], [120., 640.], [120., 120.]] {
        visual.simulate_resize(gpui::size(px(w), px(h)));
        for _ in 0..2 {
            visual.update(|window, cx| window.draw(cx).clear(cx));
            for selector in ["tool-menu-root", "shell-popup"] {
                crate::ui::popup_tests::assert_bounds(&mut visual, selector, [w, h]);
            }
        }
    }
}
