//! Нажатия и события живого `RootView`: какое меню остаётся открытым.
use crate::activity::PanelSlot;
use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use crate::overlay::diag_states::open_overlays;
use crate::state::model::RootView;
use gpui::{AppContext as _, Context, Entity, TestAppContext, Window, div, point, prelude::*, px};

fn root(cx: &mut TestAppContext) -> Entity<RootView> {
    cx.update(crate::startup::configure);
    let (tx, _rx) = smol::channel::unbounded();
    cx.new(|cx| RootView::initial_state(tx, cx))
}

fn term_menu(root: &mut RootView, cx: &mut Context<RootView>) {
    root.apply(ShellEvent::Term(TermEvent::ToggleTermMenu), cx);
    root.keep_one_popover();
}

#[gpui::test]
fn an_opened_menu_search_or_dialog_closes_the_menu_before_it(cx: &mut TestAppContext) {
    root(cx).update(cx, |root, cx| {
        term_menu(root, cx);
        assert_eq!(open_overlays(root), ["term_menu"]);
        root.apply(ShellEvent::OpenFilePanelMenu(10., 10.), cx);
        root.keep_one_popover();
        assert_eq!(open_overlays(root), ["file_panel_menu"]);
        root.palette_open = true;
        root.keep_one_popover();
        assert_eq!(open_overlays(root), ["palette"]);
        // Меню, открытое поверх поиска, его не закрывает.
        term_menu(root, cx);
        assert_eq!(open_overlays(root), ["term_menu", "palette"]);
    });
}

#[gpui::test]
fn a_press_outside_closes_the_menu_and_its_own_button_does_not_reopen_it(cx: &mut TestAppContext) {
    root(cx).update(cx, |root, cx| {
        term_menu(root, cx);
        assert!(root.press_outside(9000., 9000.));
        term_menu(root, cx);
        assert!(open_overlays(root).is_empty(), "the button closes its menu");
        // Следующее нажатие и клавиша открывают его снова.
        assert!(!root.press_outside(9000., 9000.));
        term_menu(root, cx);
        assert_eq!(open_overlays(root), ["term_menu"]);
        assert!(root.press_outside(9000., 9000.));
        root.forget_press();
        term_menu(root, cx);
        assert_eq!(open_overlays(root), ["term_menu"]);
    });
}

#[gpui::test]
fn the_plus_of_another_slot_moves_the_tool_picker(cx: &mut TestAppContext) {
    let open = |root: &mut RootView, slot, cx: &mut Context<RootView>| {
        root.press_outside(9000., 9000.);
        root.apply(ShellEvent::OpenToolPicker(slot, 1., 1., false), cx);
        root.keep_one_popover();
        root.tool_picker.map(|picker| picker.0)
    };
    root(cx).update(cx, |root, cx| {
        assert_eq!(open(root, PanelSlot::Sidebar, cx), Some(PanelSlot::Sidebar));
        assert_eq!(
            open(root, PanelSlot::MainBottom, cx),
            Some(PanelSlot::MainBottom)
        );
        assert_eq!(open(root, PanelSlot::MainBottom, cx), None);
    });
}

/// The window with the Style button of its strip in the corner.
struct Strip(Entity<RootView>);

impl Render for Strip {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.0.update(cx, |view, cx| {
            let tx = view.tx.clone();
            let button = crate::ui::titlebar_buttons::action_button(
                crate::ui::style::STRIP_BUTTON,
                "Themes, icons and background",
                kamin_theme::current_palette(),
                view.style_window,
                move |_, _| {
                    let _ = tx.try_send(ShellEvent::ToggleStyleWindow);
                },
                (crate::ui::icon::ui_icon("palette", 16.), None),
                None,
            );
            view.bind_mouse(div().size_full().flex().child(button), cx)
        })
    }
}

/// The button takes the press for itself. The window has to hear it all the same:
/// what an earlier press closed must not stay closed for this one.
#[gpui::test]
fn a_button_that_takes_the_press_opens_its_window_every_time(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (strip, cx) =
        cx.add_window_view(|_, cx| Strip(cx.new(|cx| RootView::initial_state(tx, cx))));
    let root = strip.read_with(cx, |strip, _| strip.0.clone());
    let mut click = |x: f32, y: f32| {
        cx.update(|window, cx| window.draw(cx).clear(cx));
        cx.simulate_click(point(px(x), px(y)), Default::default());
        root.update(cx, |root, cx| {
            while let Ok(event) = rx.try_recv() {
                root.apply(event, cx);
            }
            root.keep_one_popover();
            root.style_window
        })
    };
    let (button, beside) = ((12., 12.), (300., 200.));
    assert!(click(button.0, button.1), "opens");
    assert!(!click(beside.0, beside.1), "a press beside it closes it");
    assert!(click(button.0, button.1), "the next press opens it again");
    assert!(!click(button.0, button.1), "its own button closes it");
    assert!(click(button.0, button.1), "and opens it again");
}
