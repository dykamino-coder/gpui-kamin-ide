//! Кэшированный вью со своей [`FocusScope`]: пока gpui переигрывает его
//! вывод без `render`, хэндлы строк живы и достижимы Tab; вместе с вью они
//! уходят.

use super::leak_tests::{ACCENT, draw};
use super::*;
use gpui::{
    AnyView, Context, Entity, IntoElement, Render, StyleRefinement, TestAppContext,
    VisualTestContext,
};

const ROWS: usize = 5;

struct Panel {
    focus: FocusScope,
    renders: usize,
}

impl Render for Panel {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let _focus = self.focus.enter();
        self.renders += 1;
        let mut list = div().size_full().flex().flex_col();
        for index in 0..ROWS {
            let id = format!("prow:{index}");
            list = list.child(
                div()
                    .id(gpui::SharedString::from(id.clone()))
                    .h(px(20.))
                    .focus_ring(&id, 2., ACCENT)
                    .child(id),
            );
        }
        list
    }
}

struct Host {
    panel: Option<Entity<Panel>>,
    frames: usize,
}

impl Render for Host {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        begin_frame(window, cx);
        if flush(cx) {
            cx.notify();
        }
        self.frames += 1;
        let mut root = div().size_full().flex().flex_col();
        if let Some(panel) = &self.panel {
            root = root
                .child(AnyView::from(panel.clone()).cached(StyleRefinement::default().size_full()));
        }
        end_frame();
        root
    }
}

fn panel_ids() -> usize {
    debug_state()
        .2
        .iter()
        .filter(|id| id.starts_with("prow:"))
        .count()
}

fn renders(host: &Entity<Host>, cx: &mut VisualTestContext) -> usize {
    host.read_with(cx, |host, cx| host.panel.as_ref().unwrap().read(cx).renders)
}

#[gpui::test]
fn a_cached_view_keeps_its_handles_while_replayed_and_frees_them_with_itself(
    cx: &mut TestAppContext,
) {
    let _guard = keymap_tests::SERIAL
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    reset_for_tests();
    let (host, cx) = cx.add_window_view(|_, cx| {
        let panel = cx.new(|cx| Panel {
            focus: FocusScope::new(cx.entity_id()),
            renders: 0,
        });
        Host {
            panel: Some(panel),
            frames: 0,
        }
    });
    draw(cx);
    assert_eq!(panel_ids(), ROWS, "the panel's rows got handles");
    // Корень перерисовывается, панель переигрывается без `render`.
    let before = renders(&host, cx);
    for _ in 0..5 {
        host.update(cx, |_, cx| cx.notify());
        draw(cx);
    }
    assert!(host.read_with(cx, |host, _| host.frames) > 5);
    assert_eq!(renders(&host, cx), before, "the panel was replayed");
    assert_eq!(panel_ids(), ROWS, "replayed rows keep their handles");
    cx.update(|window, cx| window.focus_next(cx));
    draw(cx);
    assert_eq!(
        focused_id().as_deref(),
        Some("prow:0"),
        "replayed rows are tab stops"
    );
    cx.update(|window, cx| window.focus_next(cx));
    draw(cx);
    assert_eq!(focused_id().as_deref(), Some("prow:1"));
    // Вью ушёл и фокус ушёл с его строки — хэндлов не остаётся.
    cx.update(|window, cx| window.blur(cx));
    host.update(cx, |host, cx| {
        host.panel = None;
        cx.notify();
    });
    draw(cx);
    assert_eq!(panel_ids(), 0, "the panel's handles left with it");
    assert_eq!(debug_counts().0, 0);
}
