//! Replay сохраняет lease элементов; скрытая, но живая Entity панели
//! не удерживает lease строк, отсутствующих в кадре.

use super::leak_tests::{ACCENT, draw};
use super::*;
use gpui::{
    AnyView, Context, Entity, IntoElement, Render, StyleRefinement, TestAppContext,
    VisualTestContext,
};

const ROWS: usize = 5;

struct Panel {
    renders: usize,
}

impl Render for Panel {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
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
    hidden: bool,
    frames: usize,
}

impl Render for Host {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        begin_frame(window, cx);
        self.frames += 1;
        let mut root = div().size_full().flex().flex_col();
        if let Some(panel) = self.panel.as_ref().filter(|_| !self.hidden) {
            root = root
                .child(AnyView::from(panel.clone()).cached(StyleRefinement::default().size_full()));
        }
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
fn cached_rows_live_through_replay_but_not_a_hidden_retained_panel(cx: &mut TestAppContext) {
    let _guard = keymap_tests::SERIAL
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    reset_for_tests();
    let (host, cx) = cx.add_window_view(|_, cx| {
        let panel = cx.new(|_| Panel { renders: 0 });
        Host {
            panel: Some(panel),
            hidden: false,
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
        host.hidden = true;
        cx.notify();
    });
    draw(cx);
    assert_eq!(panel_ids(), 0, "the panel's handles left with it");
    assert_eq!(debug_counts().0, 0);
    assert!(host.read_with(cx, |host, _| host.panel.is_some()));
    host.update(cx, |host, cx| {
        host.hidden = false;
        cx.notify();
    });
    draw(cx);
    assert_eq!(
        panel_ids(),
        ROWS,
        "showing the retained Entity recreates its rows"
    );
    cx.update(|window, cx| window.focus_next(cx));
    draw(cx);
    assert_eq!(focused_id().as_deref(), Some("prow:0"));
}
