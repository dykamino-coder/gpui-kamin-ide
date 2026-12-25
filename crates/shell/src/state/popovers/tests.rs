//! Нажатия и события живого `RootView`: какое меню остаётся открытым.
use crate::activity::PanelSlot;
use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use crate::overlay::diag_states::open_overlays;
use crate::state::model::RootView;
use gpui::{AppContext as _, Context, Entity, TestAppContext};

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
