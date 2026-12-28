//! Реальные меню и настройки: локальная активация, Tab и disabled.
use crate::host_link::ShellEvent;
use crate::ui::{focus_ring::*, panel_placeholder::SlotIcon};
use gpui::{Context, Keystroke, Render, TestAppContext, VisualTestContext, prelude::*};
use smol::channel::Sender;

struct Menus {
    tx: Sender<ShellEvent>,
}

impl Render for Menus {
    fn render(&mut self, window: &mut gpui::Window, cx: &mut Context<Self>) -> impl IntoElement {
        begin_frame(window, cx);
        let p = kamin_theme::ThemeKind::Dark.palette();
        let event = || ShellEvent::WebMenuCmd("fixture".into(), 7);
        let mut root = gpui::div()
            .size_full()
            .flex()
            .flex_col()
            .key_context("Root")
            .on_action(|_: &crate::actions::PressEnter, _, cx| cx.propagate());
        for disabled in [false, true] {
            let id = if disabled {
                "layout-disabled"
            } else {
                "layout-enabled"
            };
            root = root.child(crate::ui::popover::switch_row::switch_row(
                crate::ui::popover::menu::Menu::new("layout-fixture"),
                id,
                SlotIcon::Main,
                "Panel",
                false,
                disabled.then_some("Needs another"),
                event(),
                &self.tx,
            ));
            let id = if disabled {
                "pref-disabled"
            } else {
                "pref-enabled"
            };
            root = root.child(crate::ui::cz::prefs::pref_row(
                id,
                "fixture",
                "Preference",
                "Description",
                false,
                !disabled,
                &self.tx,
                p,
            ));
            let id = if disabled {
                "scroll-disabled"
            } else {
                "scroll-enabled"
            };
            root = root.child(crate::ui::terminal_tab_controls::scroll_btn(
                id,
                "chevron-left",
                !disabled,
                1,
                p,
                &self.tx,
            ));
            let id = if disabled {
                "theme-disabled"
            } else {
                "theme-enabled"
            };
            let row = crate::ui::popover::menu::Menu::new("theme-fixture").item(id, "Theme");
            root = root.child(row.off(disabled).press({
                let tx = self.tx.clone();
                move |_, _| {
                    let _ = tx.try_send(event());
                }
            }));
        }
        root.child(crate::ui::web_menu::web_menu(
            &crate::ui::web_menu::WebMenuState {
                view: "fixture".into(),
                x: 300.,
                y: 20.,
                items: vec![
                    Some((1, "Enabled".into(), true)),
                    Some((2, "Disabled".into(), false)),
                ],
            },
            &self.tx,
        ))
    }
}

fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

#[gpui::test]
fn menu_families_consume_enter_and_space_and_skip_disabled_controls(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (_, cx) = cx.add_window_view(|_, _| Menus { tx });
    for _ in 0..3 {
        draw(cx);
    }
    let ids = debug_state().2;
    let enabled = [
        "layout-enabled",
        "pref-enabled",
        "scroll-enabled",
        "theme-enabled",
        "web-ctx-0",
    ];
    assert_eq!(
        ids.len(),
        enabled.len(),
        "disabled controls must not own focus handles: {ids:?}"
    );
    cx.update(|window, cx| window.focus_next(cx));
    for id in enabled {
        assert!(
            ids.iter().any(|registered| registered == id),
            "missing Tab stop {id}"
        );
        cx.update(|window, cx| {
            focus_id(id, window, cx);
        });
        draw(cx);
        assert_eq!(focused_id().as_deref(), Some(id));
        cx.update(|window, _| {
            let accent = crate::colors::rgba(kamin_theme::ThemeKind::Dark.palette().accent_primary);
            assert!(
                window
                    .painted_quads()
                    .iter()
                    .any(|q| q.border_color == accent.into()
                        && q.border_widths.top > gpui::px(0.).scale(1.)),
                "{id}: keyboard focus must be visible"
            );
        });
        for key in ["enter", "space"] {
            cx.update(|window, cx| window.dispatch_keystroke(Keystroke::parse(key).unwrap(), cx));
            draw(cx);
            assert!(rx.try_recv().is_ok(), "{id}: {key} must activate");
            assert!(rx.try_recv().is_err(), "{id}: {key} activated twice");
        }
    }
    let bounds = cx.debug_bounds("web-ctx-1").unwrap();
    cx.simulate_click(bounds.center(), gpui::Modifiers::default());
    assert!(
        rx.try_recv().is_err(),
        "disabled web command must not dispatch"
    );
}
