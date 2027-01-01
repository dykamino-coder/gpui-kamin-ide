//! Регрессия: файл, целиком помещённый во вьюпорт, не
//! прокручивается ни колесом, ни кликом — строка 1 не уходит под строку пути.
//! Редактор собран как в `state/frame/editor.rs`: code editor без прокрутки за
//! последнюю строку (Monaco оригинала `scrollBeyondLastLine: false`).

use gpui::{
    AppContext as _, Context, Entity, Focusable as _, IntoElement, Modifiers, ParentElement as _,
    Render, ScrollDelta, ScrollEvent, Styled as _, TestAppContext, TouchPhase, VisualTestContext,
    Window, div, point, px, size,
};
use gpui_component::input::{Editor, EditorState as CodeEditorState};

struct Host {
    input: Entity<CodeEditorState>,
    inset: f32,
}

impl Render for Host {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
            .size_full()
            .pl(px(self.inset))
            .child(Editor::new(&self.input).h_full().appearance(false))
    }
}

fn editor(
    cx: &mut TestAppContext,
    lines: usize,
    beyond: bool,
) -> (Entity<CodeEditorState>, &mut VisualTestContext) {
    let text: String = (1..=lines)
        .map(|i| format!("const v{i} = {i};\n"))
        .collect();
    with_text(cx, text, beyond, 0.)
}

fn with_text(
    cx: &mut TestAppContext,
    text: String,
    beyond: bool,
    inset: f32,
) -> (Entity<CodeEditorState>, &mut VisualTestContext) {
    cx.update(gpui_component::init);
    let mut input = None;
    let w = cx.add_window(|window, cx| {
        let st = cx.new(|cx| {
            // `beyond`: upstream-умолчание (`None`, полвьюпорта) против
            // `Some(0)` из `state/frame/editor.rs`
            let mut st = CodeEditorState::new(window, cx)
                .language("typescript")
                .folding(false)
                .scroll_beyond_last_line(if beyond { None } else { Some(0) })
                .soft_wrap(false);
            st.set_value(text.clone(), window, cx);
            st
        });
        input = Some(st.clone());
        let host = cx.new(|_| Host { input: st, inset });
        // Input читает `Root` окна (оверлеи, фокус), как в приложении
        gpui_component::Root::new(host, window, cx)
    });
    let cx = VisualTestContext::from_window(*w, cx).into_mut();
    cx.simulate_resize(size(px(600.), px(400.)));
    cx.run_until_parked();
    let st = input.unwrap();
    cx.update(|window, cx| window.focus(&st.read(cx).focus_handle(cx), cx));
    cx.run_until_parked();
    (st, cx)
}

fn offset_y(input: &Entity<CodeEditorState>, cx: &mut VisualTestContext) -> f32 {
    cx.update(|_, cx| f32::from(input.read(cx).scroll_handle.offset().y))
}

fn wheel_down(cx: &mut VisualTestContext, lines: f32) {
    cx.simulate_event(ScrollEvent {
        position: point(px(120.), px(100.)),
        delta: ScrollDelta::Lines(point(0., -lines)),
        modifiers: Modifiers::none(),
        touch_phase: TouchPhase::Moved,
        source: gpui::ScrollSource::Pointer,
    });
    cx.run_until_parked();
}

#[gpui::test]
fn wheel_does_not_scroll_a_file_that_fits(cx: &mut TestAppContext) {
    let (input, cx) = editor(cx, 9, false);
    wheel_down(cx, 5.);
    assert_eq!(offset_y(&input, cx), 0.0);
}

#[gpui::test]
fn upstream_overscroll_is_what_hid_line_one(cx: &mut TestAppContext) {
    // Контроль: с прокруткой за последнюю строку (upstream) тот же жест
    // уводит короткий файл вверх — ровно симптом карточки
    let (input, cx) = editor(cx, 9, true);
    wheel_down(cx, 5.);
    assert!(offset_y(&input, cx) < 0.0);
}

#[gpui::test]
fn long_file_still_scrolls_to_its_last_line(cx: &mut TestAppContext) {
    let (input, cx) = editor(cx, 200, false);
    wheel_down(cx, 1000.);
    let content = cx.update(|_, cx| f32::from(input.read(cx).scroll_content_height()));
    // Предел — высота текста минус вьюпорт (окно 400 минус собственные
    // отступы Input): после упора на экране остаётся ровно вьюпорт текста, а
    // не пустой хвост в полвьюпорта, как у upstream
    let off = offset_y(&input, cx);
    assert!(content > 400.0 && off < 0.0);
    let visible = content + off;
    assert!((300.0..=400.0).contains(&visible), "visible tail {visible}");
}

#[gpui::test]
fn click_on_visible_line_of_short_file_keeps_scroll(cx: &mut TestAppContext) {
    let (input, cx) = editor(cx, 9, false);
    for y in (10..260).step_by(10) {
        cx.simulate_click(point(px(120.), px(y as f32)), Modifiers::none());
        cx.run_until_parked();
        assert_eq!(
            offset_y(&input, cx),
            0.0,
            "click at y={y} scrolled the editor"
        );
    }
}

#[gpui::test]
fn extension_hover_fits_content_before_wrapping(cx: &mut TestAppContext) {
    use lsp_types::{Hover, HoverContents, MarkupContent, MarkupKind};
    let (input, cx) = editor(cx, 9, false);
    let mut show = |i: usize, value: String| {
        let target = input
            .read_with(cx, |st, _| st.range_to_bounds(&(i..i + 1)))
            .unwrap_or_else(|| panic!("symbol {i} must be laid out"));
        cx.simulate_mouse_move(target.center(), None, Modifiers::none());
        cx.run_until_parked();
        input.update(cx, |st, cx| {
            st.present_hover(
                i..i + 1,
                Hover {
                    contents: HoverContents::Markup(MarkupContent {
                        kind: MarkupKind::Markdown,
                        value,
                    }),
                    range: None,
                },
                cx,
            )
        });
        cx.run_until_parked();
        cx.update(|w, cx| w.draw(cx).clear(cx));
        cx.debug_bounds("editor-hover-size")
            .unwrap_or_else(|| {
                let active = input.read_with(cx, |st, _| st.hover_popover().is_some());
                panic!(
                    "missing popup for show({i}), target={target:?}, hover={active}, debug={}",
                    cfg!(debug_assertions)
                )
            })
            .size
    };
    let word = show(0, "hover".into());
    let short = show(1, "test hover".into());
    let long = show(2, "test hover ".repeat(50));
    eprintln!("hover word {word:?}, short {short:?}, long {long:?}");
    assert_eq!(short.height, word.height);
    assert!(short.width > word.width && short.width < long.width);
    assert!(long.width <= px(512.) && long.height > short.height);
}

#[gpui::test]
fn extension_hover_stays_in_a_narrow_editor_near_the_pointer(cx: &mut TestAppContext) {
    use lsp_types::{Hover, HoverContents, MarkedString};
    let (input, cx) = with_text(cx, "x".repeat(220), false, 290.);
    let (editor, trigger) = cx.update(|_, cx| {
        let st = input.read(cx);
        (st.input_bounds(), st.range_to_bounds(&(0..220)).unwrap())
    });
    assert!(trigger.size.width > editor.size.width);
    let pos = point(editor.right() - px(55.), trigger.center().y);
    cx.simulate_mouse_move(pos, None, Modifiers::none());
    cx.run_until_parked();
    for (i, value) in ["short".to_owned(), "wide hover ".repeat(80)]
        .into_iter()
        .enumerate()
    {
        input.update(cx, |st, cx| {
            st.present_hover(
                i..220,
                Hover {
                    contents: HoverContents::Scalar(MarkedString::String(value)),
                    range: None,
                },
                cx,
            )
        });
        cx.run_until_parked();
        cx.update(|w, cx| w.draw(cx).clear(cx));
        let popup = cx.debug_bounds("editor-hover-size").expect("visible popup");
        assert!(
            popup.left() >= editor.left()
                && popup.right() <= editor.right()
                && popup.top() >= editor.top()
                && popup.bottom() <= editor.bottom(),
            "popup {popup:?} escaped {editor:?}"
        );
        assert!(
            popup.left() <= pos.x + px(8.) && popup.right() >= pos.x - px(8.),
            "popup {popup:?} away from {pos:?}"
        );
        cx.simulate_mouse_move(popup.center(), None, Modifiers::none());
        cx.run_until_parked();
        cx.update(|w, cx| w.draw(cx).clear(cx));
        assert_eq!(cx.debug_bounds("editor-hover-size"), Some(popup));
        cx.simulate_mouse_move(pos, None, Modifiers::none());
        cx.run_until_parked();
    }
}
