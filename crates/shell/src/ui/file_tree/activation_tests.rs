//! Real GPUI events on a workspace root and a child, with no file access.

use super::{
    model::{DirEntry, TreeState},
    root_row::root_row,
    row::row_of,
};
use crate::ui::{focus_ring, pane::tree};
use gpui::{Modifiers, MouseButton, TestAppContext, Window, div, point, prelude::*, px};
use std::{cell::RefCell, rc::Rc, sync::Arc};

struct Tree(Rc<RefCell<Vec<String>>>);

impl Render for Tree {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        focus_ring::begin_frame(window, cx);
        let log = self.0.clone();
        let select =
            move |path, control, shift| log.borrow_mut().push(format!("{path} {control} {shift}"));
        let log = self.0.clone();
        let open = move |path| log.borrow_mut().push(format!("open {path}"));
        let log = self.0.clone();
        let menu = move |path, folder, _, _| log.borrow_mut().push(format!("menu {path} {folder}"));
        let state = TreeState::default();
        let p = kamin_theme::current_palette();
        let child = DirEntry {
            name: "item".into(),
            is_dir: false,
            linked: false,
        };
        let name = "tree-activation";
        let root = root_row("root", "root", true, &state, p, &open, &menu, &select, name);
        let item = row_of(
            &child,
            "item",
            &state,
            &Arc::from([]),
            1.,
            false,
            false,
            p,
            &open,
            &open,
            &menu,
            &select,
            name,
        );
        tree::strip(name).around(div().flex().flex_col().w_full().child(root).child(item))
    }
}

#[gpui::test]
fn the_workspace_and_its_files_act_on_release_and_respect_modifiers(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let log = Rc::new(RefCell::new(Vec::new()));
    let (_, cx) = cx.add_window_view(|_, _| Tree(log.clone()));
    let none = Modifiers::default();
    for (i, path) in ["root", "item"].iter().enumerate() {
        let at = point(px(64.), px(tree::LINE_H * (i as f32 + 0.5)));
        cx.simulate_mouse_down(at, MouseButton::Left, none);
        assert!(log.borrow().is_empty());
        cx.simulate_mouse_up(at, MouseButton::Left, none);
        assert_eq!(
            log.take(),
            [format!("{path} false false"), format!("open {path}")]
        );
        for (control, shift) in [(true, false), (false, true), (true, true)] {
            cx.simulate_click(
                at,
                Modifiers {
                    control,
                    shift,
                    ..none
                },
            );
            assert_eq!(log.take(), [format!("{path} {control} {shift}")]);
        }
        cx.simulate_mouse_down(at, MouseButton::Right, none);
        cx.simulate_mouse_up(at, MouseButton::Right, none);
        assert_eq!(log.take(), [format!("menu {path} {}", i == 0)]);
        cx.update(|window, cx| {
            focus_ring::focus_id(&format!("frow:{path}"), window, cx);
        });
        cx.update(|window, cx| window.draw(cx).clear(cx));
        for key in ["enter", "space"] {
            cx.simulate_keystrokes(key);
            assert!(log.borrow().is_empty(), "activation waits for release");
            cx.simulate_event(gpui::KeyUpEvent {
                keystroke: gpui::Keystroke::parse(key).unwrap(),
            });
            assert_eq!(
                log.take(),
                [format!("{path} false false"), format!("open {path}")]
            );
        }
    }
    let start = point(px(64.), px(tree::LINE_H * 1.5));
    let end = point(px(98.), start.y);
    cx.simulate_mouse_down(start, MouseButton::Left, none);
    cx.simulate_mouse_move(end, Some(MouseButton::Left), none);
    cx.simulate_mouse_up(end, MouseButton::Left, none);
    assert!(
        log.borrow().is_empty(),
        "dragging within a row must not open it"
    );
}
