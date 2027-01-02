//! Ресурс, сменившийся после шага документа: следующий кадр собирает шаг
//! заново (а не повторяет записанный и не собирает внутри `Window::draw`),
//! после чего кадр снова устаивается.

use super::box_repaint_tests::frames;
use super::l0_tests::builds;
use super::painted_rects::current_rects;
use super::tests::{frame, open, open_document, open_sized};
use crate::Document;
use crate::resources::images::tests_support::{TempDir, png_sized};
use gpui::{TestAppContext, VisualTestContext};

#[gpui::test]
fn a_resource_changed_after_the_step_rebuilds_the_next_frame(cx: &mut TestAppContext) {
    let mut dir = TempDir::new("l0-step-resource");
    dir.write("late.png", &png_sized(4, 4, [9, 9, 9, 255]));
    let page = dir.path().join("page.html");
    let doc = Document::builder("<img src='late.png'><p>text after the image</p>", "")
        .path(&page)
        .build()
        .unwrap();
    let (view, cx) = open_document(cx, doc);
    for _ in 0..3 {
        frame(cx);
    }
    let (settled, inside) = builds(&view, cx);
    frame(cx);
    assert_eq!(builds(&view, cx).0, settled, "a settled frame was rebuilt");
    // A new file revision between frames (another length, whatever the clock).
    dir.write("late.png", &png_sized(8, 6, [9, 9, 9, 255]));
    frame(cx);
    let (rebuilt, inside_after) = builds(&view, cx);
    assert!(
        rebuilt > settled,
        "the frame after the resource changed was a replay"
    );
    assert_eq!(inside_after, inside, "the rebuild ran inside draw");
    for _ in 0..3 {
        frame(cx);
    }
    let (again, inside_again) = builds(&view, cx);
    frame(cx);
    assert_eq!(builds(&view, cx).0, again, "the frame did not settle again");
    assert_eq!(inside_again, inside, "a frame was built inside draw");
}

#[gpui::test]
fn a_refresh_completed_between_frames_still_revokes_layout(cx: &mut TestAppContext) {
    let mut dir = TempDir::new("l0-finished-refresh");
    dir.write("late.png", &png_sized(4, 4, [9, 9, 9, 255]));
    let page = dir.path().join("page.html");
    let html = "<!doctype html><style>body{margin:0}img{display:block}</style>\
                <img src='late.png'><div style='height:10px;background:red'></div>";
    let doc = Document::builder(html, "").path(&page).build().unwrap();
    let (view, cx) = open_document(cx, doc);
    for _ in 0..3 {
        frame(cx);
    }
    assert_eq!(current_rects(cx, 0xff0000)[0][1], 4.);
    let before = builds(&view, cx);
    frame(cx);
    assert_eq!(builds(&view, cx), before);

    dir.write("late.png", &png_sized(8, 6, [9, 9, 9, 255]));
    cx.update(|_, cx| {
        let mut images = view.read(cx).doc.state.values.images.borrow_mut();
        assert!(images.revalidate() > 0);
        images.complete_pending();
        assert!(!images.has_pending());
    });
    frame(cx);
    assert_eq!(current_rects(cx, 0xff0000)[0][1], 6.);
    assert_eq!(builds(&view, cx), (before.0 + 1, before.1));
}

#[gpui::test]
fn a_fixed_image_refresh_discards_paragraphs_without_a_complete_read_set(cx: &mut TestAppContext) {
    let mut dir = TempDir::new("l0-fixed-image");
    dir.write("fixed.png", &png_sized(4, 4, [9, 9, 9, 255]));
    let page = dir.path().join("page.html");
    let text = "<p>alpha beta gamma delta</p>".repeat(40);
    let html = format!(
        "<body style='margin:0'><div style='padding:1px'>{text}</div>\
         <img src='fixed.png' width='4' height='4'></body>"
    );
    let doc = Document::builder(&html, "").path(&page).build().unwrap();
    let (view, cx) = open_document(cx, doc);
    frame(cx);
    cx.update(|_, cx| view.update(cx, |v, _| v.viewport.0 = 401.));
    frame(cx);
    let before = builds(&view, cx);
    let resumed = cx.update(|_, cx| view.read(cx).doc.reuse.paragraphs.stats().resumed);
    dir.write("fixed.png", &png_sized(8, 6, [35, 90, 12, 255]));
    cx.update(|_, cx| {
        let mut images = view.read(cx).doc.state.values.images.borrow_mut();
        assert!(images.revalidate() > 0);
        images.complete_pending();
    });
    // A width change needs the paragraphs even if a full paint replay
    // would otherwise hide their reuse.
    cx.update(|_, cx| view.update(cx, |v, _| v.viewport.0 = 300.));
    frame(cx);
    assert_eq!(builds(&view, cx).0, before.0 + 1);
    let stats = cx.update(|_, cx| view.read(cx).doc.reuse.paragraphs.stats());
    assert_eq!(stats.resumed, resumed, "{stats:?}");
    frame(cx);
    assert_eq!(builds(&view, cx).0, before.0 + 1);
}

fn document(dir: &TempDir, html: &str) -> Document {
    Document::builder(html, "")
        .path(&dir.path().join("page.html"))
        .build()
        .unwrap()
}

fn settle(cx: &mut VisualTestContext) {
    for _ in 0..3 {
        frame(cx);
    }
}

// The scene includes atlas addresses and clipping ids specific to a window.
// Compare the colors of the glyphs drawn, independent of those allocations.
fn tile_glyphs(cx: &mut VisualTestContext) -> [usize; 2] {
    cx.update(|window, _| {
        let sequence = window.painted_sequence();
        [0xff0000, 0x00ff00].map(|rgb| {
            let color = format!("color: {:?}", gpui::Hsla::from(gpui::rgb(rgb)));
            sequence
                .iter()
                .filter(|(item, _)| {
                    (item.starts_with("glyph ") || item.starts_with("subpixel "))
                        && item.contains(&color)
                })
                .count()
        })
    })
}

#[gpui::test]
fn text_clip_tracks_the_replaced_background_on_resize(cx: &mut TestAppContext) {
    let mut app = TestAppContext::build_with_text_system(
        cx.dispatcher.clone(),
        None,
        std::sync::Arc::new(crate::test_glyphs::GlyphTextSystem),
    );
    let mut dir = TempDir::new("text-clip-refresh");
    let html = "<body><main><p>prefix <span style='color:transparent;\
                background-image:url(tile.png);background-clip:text'>XXXX</span></p></main></body>";
    dir.write("tile.png", &png_sized(4, 4, [255, 0, 0, 255]));
    let (view, vcx) = open_document(&mut app, document(&dir, html));
    frame(vcx);
    vcx.update(|_, cx| view.update(cx, |v, _| v.viewport.0 = 401.));
    settle(vcx);
    assert_eq!(tile_glyphs(vcx), [4, 0]);
    dir.write("tile.png", &png_sized(8, 6, [0, 255, 0, 255]));
    vcx.update(|_, cx| {
        view.update(cx, |v, _| {
            let mut images = v.doc.state.values.images.borrow_mut();
            assert!(images.revalidate() > 0);
            images.complete_pending();
            v.viewport.0 = 300.;
        })
    });
    frame(vcx);
    let actual = tile_glyphs(vcx);
    let (_, fresh) = open_sized(&mut app, document(&dir, html), (300., 300.));
    settle(fresh);
    let expected = tile_glyphs(fresh);
    assert_eq!(expected, [0, 4]);
    assert_eq!(actual, expected);
}

fn band_and_marker(cx: &mut VisualTestContext) -> [Vec<[f32; 4]>; 2] {
    [0xff0000, 0x0000ff].map(|color| current_rects(cx, color))
}

#[gpui::test]
fn a_float_image_resize_after_replays_changes_the_hosts_intrinsic_width(cx: &mut TestAppContext) {
    let mut dir = TempDir::new("band-intrinsic-refresh");
    let html = "<body style='margin:0'><div style='display:inline-block;background:red'>\
                <img style='float:left' src='a.png'>\
                <i style='float:left;width:10px;height:10px'></i></div>\
                <b style='display:inline-block;width:5px;height:5px;background:blue'></b></body>";
    dir.write("a.png", &png_sized(20, 12, [0, 0, 0, 255]));
    let (view, vcx) = open_document(cx, document(&dir, html));
    settle(vcx);
    let old = band_and_marker(vcx);
    let (built, replayed) = frames(&view, vcx);
    for _ in 0..5 {
        frame(vcx);
    }
    assert_eq!(frames(&view, vcx), (built, replayed + 5));
    dir.write("a.png", &png_sized(80, 12, [0, 0, 0, 255]));
    frame(vcx);
    let actual = band_and_marker(vcx);
    let (_, fresh) = open_document(cx, document(&dir, html));
    settle(fresh);
    let expected = band_and_marker(fresh);
    assert!(expected[0][0][2] > old[0][0][2], "host did not widen");
    assert!(expected[1][0][0] > old[1][0][0], "marker did not move");
    assert_eq!(actual, expected);
}

#[gpui::test]
fn a_deferred_float_iframe_settles_and_replays(cx: &mut TestAppContext) {
    let html = "<body><main>\
                <iframe srcdoc='hello' style='float:left;width:100px;height:60px'></iframe>\
                <div style='float:left;width:10px;height:10px;background:red'></div></main></body>";
    let (view, vcx) = open(cx, html);
    settle(vcx);
    let (built, replayed) = frames(&view, vcx);
    frame(vcx);
    frame(vcx);
    let after = frames(&view, vcx);
    let marker = current_rects(vcx, 0xff0000);
    let (_, fresh) = open(cx, html);
    settle(fresh);
    assert_eq!(marker.len(), 1);
    assert_eq!(marker, current_rects(fresh, 0xff0000));
    assert_eq!(after, (built, replayed + 2));
}
