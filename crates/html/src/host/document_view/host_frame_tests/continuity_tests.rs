//! A changing host text prefix moves cached document text slots between frames.

use super::*;

struct TextHost {
    page: Entity<DocumentView>,
    pulse: bool,
}

impl Render for TextHost {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
            .relative()
            .w(px(400.))
            .h(px(300.))
            .child(
                div()
                    .absolute()
                    .top_0()
                    .left_0()
                    .child("host")
                    .children(self.pulse.then_some("another host line")),
            )
            .child(self.page.clone())
    }
}

#[gpui::test]
fn host_text_changes_carry_document_ranges_until_the_next_scroll(cx: &mut TestAppContext) {
    let (_one, _reader) = crate::why::test_reader();
    let html = super::super::fixed_tests::rows(&super::super::fixed_tests::fixed_box());
    let (host, cx) = cx.add_window_view(move |window, cx| TextHost {
        page: DocumentView::open(
            &mut Document::builder(&html, ""),
            size(px(400.), px(300.)),
            window,
            cx,
        )
        .unwrap(),
        pulse: false,
    });
    frame(cx);
    frame(cx);
    let page = cx.update(|_, cx| host.read(cx).page.clone());
    let builds = cx.update(|_, cx| {
        page.read(cx).document.take_root_phases();
        page.read(cx).document.retained_frames().0
    });
    let fixed = super::super::fixed_tests::boxes(cx);
    for pulse in [true, false, true, false] {
        cx.update(|_, cx| {
            host.update(cx, |host, cx| {
                host.pulse = pulse;
                cx.notify();
            });
        });
        draw(cx);
        let phases = cx.update(|_, cx| page.read(cx).document.take_root_phases());
        assert_eq!(phases["work_calls"]["total"], 0, "{phases}");
        super::super::fixed_tests::wheel(cx);
        draw(cx);
        assert_eq!(
            cx.update(|_, cx| page.read(cx).document.retained_frames().0),
            builds,
            "cached ancestor copies must carry relocated text ranges: {:?}",
            crate::why::take()
        );
        assert_eq!(super::super::fixed_tests::boxes(cx), fixed);
        cx.update(|_, cx| page.read(cx).document.take_root_phases());
    }
    assert!(super::super::fixed_tests::root(&page, cx).offset().y < px(0.));
}

/// A panel that paints its background, then the document (an IDE pane).
struct Panel(Entity<DocumentView>);

impl Render for Panel {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
            .size_full()
            .bg(gpui::rgb(0xeeeeee))
            .child(self.0.clone())
    }
}

/// The host keeps the panel as a cached view: a host frame copies its paint.
struct PanelHost {
    panel: Entity<Panel>,
    pulse: bool,
}

impl Render for PanelHost {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        use gpui::Styled as _;
        let style = gpui::StyleRefinement::default().size_full();
        let mark = div().absolute().bottom_0().right_0().h(px(10.));
        div()
            .relative()
            .w(px(400.))
            .h(px(300.))
            .child(AnyView::from(self.panel.clone()).cached(style))
            .child(
                mark.w(px(if self.pulse { 10. } else { 11. }))
                    .bg(gpui::rgb(0x00ff00)),
            )
    }
}

/// A host frame copies the panel's paint, where the document's record starts
/// after the panel's background and continues through the copy; then the
/// document's own frame replays its record from that copy. The box under
/// the pointer and its `cursor` stay in both frames: with the document in a
/// scene layer (its record replays from the layer) and without one (from the
/// copy in the frame's scene).
#[gpui::test]
fn a_record_replayed_from_a_cached_copy_keeps_its_pointer_targets(cx: &mut TestAppContext) {
    replay_from_a_copy(cx, true);
    replay_from_a_copy(cx, false);
}

fn replay_from_a_copy(cx: &mut TestAppContext, layers: bool) {
    let html = "<style>body{margin:0}p{margin:0;height:40px}</style><p>row</p><p>row</p>\
        <div style='cursor:pointer;height:40px;background:blue'></div><p>row</p>";
    let (host, cx) = cx.add_window_view(move |window, cx| {
        window.set_scene_layers(layers);
        let page = DocumentView::open(
            &mut Document::builder(html, ""),
            size(px(400.), px(300.)),
            window,
            cx,
        )
        .unwrap();
        let panel = cx.new(|_| Panel(page));
        PanelHost {
            panel,
            pulse: false,
        }
    });
    frame(cx);
    frame(cx);
    let page = cx.update(|_, cx| host.read(cx).panel.read(cx).0.clone());
    let space = cx.update(|_, cx| page.read(cx).document.pointer_space());
    let frames =
        |cx: &mut VisualTestContext| cx.update(|_, cx| page.read(cx).document.retained_frames());
    let cursor = |cx: &mut VisualTestContext| {
        let at = gpui::point(px(10.), px(100.));
        cx.update(|window, _| window.element_at(at, space).map(|t| t.cursor))
    };
    let pointer = Some(Some(gpui::CursorStyle::PointingHand));
    assert_eq!(cursor(cx), pointer, "fresh");
    for pulse in [true, false] {
        let (builds, replays) = frames(cx);
        cx.update(|_, cx| {
            host.update(cx, |host, cx| {
                host.pulse = pulse;
                cx.notify();
            })
        });
        draw(cx);
        assert_eq!(frames(cx), (builds, replays), "the host copied the panel");
        assert_eq!(cursor(cx), pointer, "the host's copy");
        cx.update(|_, cx| page.update(cx, |_, cx| cx.notify()));
        draw(cx);
        assert_eq!(
            frames(cx),
            (builds, replays + 1),
            "the document replayed its record"
        );
        assert_eq!(cursor(cx), pointer, "the document's replay from the copy");
    }
}
