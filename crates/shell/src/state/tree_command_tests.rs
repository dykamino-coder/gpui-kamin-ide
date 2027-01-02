//! Exercise the root key map, asynchronous file opening and tooltip lifetime.
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::state::{editor_journal::Entry, editor_owners::Open, model::RootView};
use crate::ui::{
    focus_ring::{self, FocusRing as _},
    modal::ModalAction,
};
use gpui::{
    Context, Entity, IntoElement, Keystroke, Render, TestAppContext, VisualTestContext, Window,
    div, point, prelude::*, px,
};
use smol::channel::Receiver;

const PATH: &str = "C:/project/a.rs";
const ROW: &str = "frow:C:/project/a.rs";
pub(super) struct Panel(pub(super) Entity<RootView>);

impl Render for Panel {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        focus_ring::begin_frame(window, cx);
        self.0.update(cx, |view, cx| {
            let row = div()
                .id("row")
                .size_full()
                .focus_ring(ROW, 2., gpui::red().into());
            let content = div()
                .size_full()
                .track_focus(&view.focus_handle)
                .key_context(view.keys_go_to())
                .child(row);
            let root = view.bind_actions(content, cx);
            view.bind_mouse(root, cx)
        })
    }
}

pub(super) fn fixture(
    cx: &mut TestAppContext,
) -> (
    Entity<RootView>,
    Receiver<ShellEvent>,
    &mut VisualTestContext,
) {
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (panel, cx) =
        cx.add_window_view(|_, cx| Panel(cx.new(|cx| RootView::initial_state(tx, cx))));
    let root = panel.read_with(cx, |p, _| p.0.clone());
    root.update_in(cx, |view, window, cx| {
        crate::state::frame::focus::own_keys(&view.focus_handle, window, cx);
        view.tree_mut(cx, |tree| tree.selected.insert(PATH.into()));
    });
    cx.update(|window, cx| window.draw(cx).clear(cx));
    cx.simulate_click(point(px(10.), px(10.)), Default::default());
    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        assert!(focus_ring::is_focused(ROW, window));
    });
    (root, rx, cx)
}

fn press(
    key: &'static str,
    cx: &mut VisualTestContext,
    rx: &Receiver<ShellEvent>,
) -> Option<ModalAction> {
    cx.update(|window, cx| window.dispatch_keystroke(Keystroke::parse(key).unwrap(), cx));
    std::iter::from_fn(|| rx.try_recv().ok()).find_map(|event| match event {
        ShellEvent::OpenModal(m) => Some(m.action),
        _ => None,
    })
}

#[gpui::test]
fn tree_f2_opens_the_row_rename(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    let (_root, rx, cx) = fixture(cx);
    assert!(matches!(press("f2", cx, &rx), Some(ModalAction::RenameFs {path}) if path == PATH));
}

#[gpui::test]
fn tree_delete_after_file_load_keeps_the_row_in_charge(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    let (root, rx, cx) = fixture(cx);
    open_file(&root, cx);
    cx.update(|window, _| {
        assert!(focus_ring::is_focused(ROW, window));
    });
    assert!(
        matches!(press("delete", cx, &rx), Some(ModalAction::DeleteFs {path,..}) if path == PATH)
    );
}

#[gpui::test]
fn tree_delete_only_acts_on_focused_rows_without_overlays(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    let (root, rx, cx) = fixture(cx);
    root.update(cx, |r, _| r.new_session_menu = Some((10., 10.)));
    assert!(press("delete", cx, &rx).is_none());
    root.update_in(cx, |r, window, cx| {
        r.new_session_menu = None;
        window.focus(&r.focus_handle, cx);
    });
    assert!(press("delete", cx, &rx).is_none());
    assert!(press("f2", cx, &rx).is_none());
}

fn show(root: &Entity<RootView>, cx: &mut VisualTestContext, x: f32) -> bool {
    root.update(cx, |view, cx| {
        view.apply(
            ShellEvent::TooltipShow(PATH.into(), crate::ui::tooltip::Spot::pointer(x, 10.)),
            cx,
        );
        view.tooltip_live.is_some()
    })
}

#[gpui::test]
fn tree_tooltip_press_requires_real_motion_before_redisplay(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    let (root, _, cx) = fixture(cx);
    let pos = point(px(20.), px(10.));
    cx.simulate_mouse_move(pos, None, Default::default());
    assert!(show(&root, cx, 20.));
    cx.simulate_click(pos, Default::default());
    root.read_with(cx, |view, _| assert!(view.tooltip_live.is_none()));
    cx.simulate_mouse_move(pos, None, Default::default());
    assert!(!show(&root, cx, 20.));
    cx.simulate_mouse_move(point(px(50.), px(10.)), None, Default::default());
    assert!(show(&root, cx, 50.));
}

#[gpui::test]
fn tree_tooltip_menu_hides_the_old_target_even_after_dismissal(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    let (root, _, cx) = fixture(cx);
    cx.simulate_mouse_move(point(px(20.), px(10.)), None, Default::default());
    assert!(show(&root, cx, 20.));
    root.update_in(cx, |view, window, cx| {
        view.apply(
            ShellEvent::Ed(EdEvent::OpenFileMenu(PATH.into(), false, 20., 10.)),
            cx,
        );
        view.keep_one_popover();
        let _ = view.overlay_stack(window, cx);
        assert!(view.tooltip_live.is_none());
        view.apply(ShellEvent::Ed(EdEvent::CloseFileMenu), cx);
        view.keep_one_popover();
        let _ = view.overlay_stack(window, cx);
    });
    assert!(!show(&root, cx, 20.));
}

fn open_file(root: &Entity<RootView>, cx: &mut VisualTestContext) {
    root.update_in(cx, |view, window, cx| {
        view.ed.editor_tabs_session = Some("A".into());
        view.ed.owners.pending.push(Open {
            owner: "A".into(),
            ticket: 1,
            read_id: 1,
            entry: Entry {
                path: PATH.into(),
                ..Default::default()
            },
            target: None,
            reply: Some(Ok(Default::default())),
            restore: false,
            select: true,
        });
        view.frame_editor_open(window, cx);
        assert_eq!(view.ed.editor_tabs.len(), 1);
    });
}

#[gpui::test]
fn tree_ctrl_w_asks_before_discarding_the_active_file(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    let (root, rx, cx) = fixture(cx);
    open_file(&root, cx);
    root.update_in(cx, |view, window, cx| {
        view.ed.editor_tabs[0].dirty = true;
        window.focus(&view.focus_handle, cx);
    });
    let action = press("ctrl-w", cx, &rx);
    assert!(matches!(action, Some(ModalAction::DiscardEditorTabs(_))));
    root.read_with(cx, |view, _| assert!(view.ed.editor_tabs[0].dirty));
}

#[gpui::test]
fn tree_multi_delete_excludes_the_workspace_and_rename_uses_focus(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    let (root, rx, cx) = fixture(cx);
    root.update(cx, |r, cx| {
        r.workspace = Some("C:/project".into());
        r.tree_mut(cx, |tree| {
            tree.selected.insert("C:/project/b.rs".into());
            tree.selected.insert("C:/project".into());
        });
    });
    assert!(matches!(press("f2",cx,&rx),Some(ModalAction::RenameFs { path }) if path == PATH));
    let Some(ModalAction::DeleteFsMany { mut paths }) = press("delete", cx, &rx) else {
        panic!("expected one confirmation for the selection")
    };
    paths.sort();
    assert_eq!(paths, [PATH, "C:/project/b.rs"]);
}

#[gpui::test]
fn tree_keys_do_not_reach_a_selected_row_from_a_focused_input(cx: &mut TestAppContext) {
    use gpui::Focusable as _;
    let _scope = focus_ring::test_scope::isolate(cx);
    let (root, rx, cx) = fixture(cx);
    open_file(&root, cx);
    let input = root.update_in(cx, |r, window, cx| {
        let input = r.ed.editor_tabs[0].input.clone();
        window.focus(&input.read(cx).focus_handle(cx), cx);
        input
    });
    assert!(press("delete", cx, &rx).is_none());
    assert!(press("f2", cx, &rx).is_none());
    cx.update(|window, cx| assert!(input.read(cx).focus_handle(cx).is_focused(window)));
}

#[gpui::test]
fn tree_tooltip_does_not_cover_a_keyboard_dialog(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    let (root, _, cx) = fixture(cx);
    cx.simulate_mouse_move(point(px(20.), px(10.)), None, Default::default());
    assert!(show(&root, cx, 20.));
    root.update(cx, |r, cx| {
        let dialog = crate::ui::fmenu::prompts::rename(PATH.into());
        r.apply(ShellEvent::OpenModal(dialog), cx);
        r.keep_one_popover();
        assert!(r.tooltip_live.is_none());
    });
    assert!(!show(&root, cx, 20.));
}
