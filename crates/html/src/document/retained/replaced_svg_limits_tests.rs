//! Replaced SVG sources obey percentage width and viewport height limits.
use super::tests::{frame, open_document};
use crate::Document;
use crate::resources::images::tests_support::TempDir;
use gpui::TestAppContext;

#[gpui::test]
fn svg_auto_size_transfers_max_constraints_through_its_natural_ratio(cx: &mut TestAppContext) {
    for (width, height, border, expected) in [
        ("100%", "100vh", 0, (200.0, 300.0)),
        ("50%", "100vh", 0, (100.0, 150.0)),
        ("100%", "25vh", 0, (50.0, 75.0)),
        ("100%", "25vh", 1, (52.0, 77.0)),
    ] {
        let mut dir = TempDir::new("svg-max-constraints");
        dir.write("image.svg", br##"<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1800" viewBox="0 0 1200 1800"><path fill="#123456" d="M0 0h1200v1800H0z"/></svg>"##);
        let page = dir.path().join("page.html");
        let html = format!(
            "<style>body{{margin:0}}main{{width:200px}}figure{{margin:0}}\
             img{{display:block;margin:auto;max-width:{width};max-height:{height};\
             background:#123456;border:{border}px solid red}}</style>\
             <main><figure><img src='image.svg'></figure></main>"
        );
        let doc = Document::builder(&html, "").path(&page).build().unwrap();
        let (_view, cx) = open_document(cx, doc);
        for _ in 0..3 {
            frame(cx);
        }
        let sizes: Vec<_> = cx.update(|window, _| {
            let scale = window.scale_factor();
            window
                .painted_quads()
                .iter()
                .filter(|quad| quad.background == gpui::rgb(0x123456).into())
                .map(|quad| {
                    (
                        quad.bounds.size.width.0 / scale,
                        quad.bounds.size.height.0 / scale,
                    )
                })
                .collect()
        });
        assert!(
            sizes
                .iter()
                .any(|(w, h)| (w - expected.0).abs() < 1.0 && (h - expected.1).abs() < 1.0),
            "{width} / {height}: {sizes:?}, expected {expected:?}"
        );
    }
}
