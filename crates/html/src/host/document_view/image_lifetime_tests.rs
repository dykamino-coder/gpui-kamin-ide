//! Intrinsic image geometry and composition survive relayout and cached host frames.

use super::tests::frame;
use super::*;
use gpui::{TestAppContext, VisualTestContext, size};

struct Frame {
    page: Entity<DocumentView>,
}
impl Render for Frame {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
            .id("frame")
            .relative()
            .size_full()
            .flex()
            .flex_col()
            .child(div().h(px(76.)).flex_shrink_0())
            .child(
                div()
                    .w_full()
                    .h(px(600.))
                    .overflow_hidden()
                    .flex_shrink_0()
                    .child(
                        self.page
                            .clone()
                            .cached(gpui::StyleRefinement::default().size_full()),
                    ),
            )
            .child(
                gpui::deferred(
                    div()
                        .absolute()
                        .right(px(0.))
                        .top(px(80.))
                        .w(px(300.))
                        .h(px(100.))
                        .bg(gpui::rgb(0x222222)),
                )
                .with_priority(usize::MAX),
            )
    }
}
fn open<'a>(
    cx: &'a mut TestAppContext,
    html: &str,
) -> (Entity<DocumentView>, &'a mut VisualTestContext) {
    let mut page = None;
    let (_, cx) = cx.add_window_view(|window, cx| {
        let document = Document::builder(html, "").build_for_view(true).unwrap();
        let view = cx.new(|cx| DocumentView::new(document, size(px(400.), px(300.)), window, cx));
        view.read(cx).focus.clone().focus(window, cx);
        page = Some(view.clone());
        Frame { page: view }
    });
    frame(cx);
    frame(cx);
    (page.unwrap(), cx)
}
fn page() -> String {
    let mut png = std::io::Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(240, 160, image::Rgba([25, 150, 210, 255]))
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let url = crate::resources::images::fixtures::data_url("image/png", png.get_ref());
    format!(
        "<!doctype html><style>body{{margin:0}}img{{width:100%}}\
         @media(min-width:600px){{img{{float:right;width:45%;\
         clip-path:polygon(20% 0,100% 0,100% 100%,0 100%);\
         shape-outside:polygon(20% 0,100% 0,100% 100%,0 100%)}}}}\
         p{{margin:0}}blockquote{{margin:0;padding:30px;background:#f80}}\
         @media(min-width:800px){{blockquote{{clip-path:polygon(60px 0,68% 0,65% 100%,0 100%)}}}}\
         header{{height:160px;background:#aaa}}footer{{height:1200px}}</style>\
         <article><header></header><img src='{url}'><p>{0}</p><blockquote>{0}</blockquote>\
         <p>{0}</p></article><footer></footer>",
        "one two three four five six seven eight nine ten ".repeat(3)
    )
}

fn pictures(cx: &mut VisualTestContext) -> Vec<gpui::Bounds<gpui::ScaledPixels>> {
    cx.update(|window, _| {
        window
            .painted_sequence()
            .into_iter()
            .chain(window.painted_group_sequences().into_iter().flatten())
            .filter_map(|(kind, bounds)| kind.starts_with("image ").then_some(bounds))
            .collect()
    })
}

fn resize(view: &Entity<DocumentView>, cx: &mut VisualTestContext, width: f32) {
    cx.update(|_, cx| {
        view.update(cx, |view, cx| {
            view.resize(size(px(width), px(600.)), cx).unwrap()
        })
    });
    cx.simulate_resize(size(px(width), px(600.)));
    frame(cx);
    frame(cx);
}

#[gpui::test]
fn intrinsic_image_survives_media_resize_relayout_and_reopen(cx: &mut TestAppContext) {
    let html = page();
    let (view, vcx) = open(cx, &html);
    vcx.simulate_scale_factor_change(1.25);
    for width in [1440., 375., 800., 1440., 375., 1440.] {
        resize(&view, vcx, width);
        let images = pictures(vcx);
        assert_eq!(images.len(), 1, "image disappeared at width {width}");
        assert!(images[0].size.width.0 > 0. && images[0].size.height.0 > 0.);
        let groups = vcx.update(|window, _| window.painted_groups());
        if width >= 800. {
            assert!(
                groups.0.len() >= 2 && groups.1.len() >= 2,
                "missing clip groups at {width}: {groups:?}"
            );
        }
        let (fresh_view, fresh) = open(vcx, &html);
        fresh.simulate_scale_factor_change(1.25);
        resize(&fresh_view, fresh, width);
        assert_eq!(images, pictures(fresh), "fresh layout at width {width}");
        assert_eq!(
            groups,
            fresh.update(|window, _| window.painted_groups()),
            "fresh groups at width {width}"
        );
        for _ in 0..3 {
            vcx.update(|window, cx| {
                window
                    .root::<Frame>()
                    .unwrap()
                    .unwrap()
                    .update(cx, |_, cx| cx.notify());
            });
            vcx.run_until_parked();
            vcx.update(|window, cx| window.draw(cx).clear(cx));
            assert_eq!(images, pictures(vcx), "host-only frame at width {width}");
            assert_eq!(
                groups,
                vcx.update(|window, _| window.painted_groups()),
                "host-only groups at width {width}"
            );
        }
        for _ in 0..3 {
            vcx.simulate_keystrokes("end");
            frame(vcx);
            vcx.simulate_keystrokes("home");
            frame(vcx);
            frame(vcx);
            assert_eq!(images, pictures(vcx), "return from scroll at width {width}");
            assert_eq!(
                groups,
                vcx.update(|window, _| window.painted_groups()),
                "groups after scroll at width {width}"
            );
        }
    }
}
