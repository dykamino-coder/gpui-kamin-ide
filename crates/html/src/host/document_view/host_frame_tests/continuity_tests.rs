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
