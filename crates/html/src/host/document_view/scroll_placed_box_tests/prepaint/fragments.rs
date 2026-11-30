//! The same absolute overlay is built in both column fragments.
use super::*;

#[gpui::test]
fn placed_prepaint_multicol_keeps_both_fragments(cx: &mut TestAppContext) {
    for (mode, dir) in AXES {
        let dims = if mode == "horizontal-tb" {
            "width:300px;height:100px"
        } else {
            "width:100px;height:300px"
        };
        let content = format!(
            "<main style='columns:2;column-gap:20px;{dims};column-fill:auto'>\
             <div style='position:relative;font:20px/20px sans-serif'>\
             x<span style='position:absolute;width:800px;height:600px;background:#0f0'></span>{}</div></main>",
            " x<br>".repeat(8)
        );
        let mut app = cx.clone();
        let (view, vcx) = open(&mut app, &page(mode, dir, &content));
        let range = reach(&view, vcx);
        let quads = vcx.update(|window, _| {
            let scale = window.scale_factor();
            window
                .painted_quads()
                .into_iter()
                .filter_map(|q| {
                    let fill = format!("{:?}", q.background);
                    (fill.contains("h: 0.33333334") && fill.contains("a: 1.0")).then(|| {
                        let t = q.transformation.translation;
                        [
                            (q.bounds.origin.x.0 + t[0]) / scale,
                            (q.bounds.origin.y.0 + t[1]) / scale,
                            q.bounds.size.width.0 / scale,
                            q.bounds.size.height.0 / scale,
                        ]
                    })
                })
                .collect::<Vec<_>>()
        });
        assert!(
            quads.len() >= 2,
            "fixture must paint both fragments: {mode}/{dir}: {quads:?}"
        );
        if mode == "horizontal-tb" {
            let bottom = quads.iter().map(|r| r[1] + r[3]).fold(0., f32::max);
            assert!(
                f32::from(range.y) + 300. >= bottom - 1.,
                "lost first column: {mode}/{dir}: {range:?}, {quads:?}"
            );
        } else {
            let left = quads.iter().map(|r| r[0]).fold(0., f32::min);
            assert!(
                f32::from(range.x) >= -left - 1.,
                "lost column: {mode}/{dir}: {range:?}, {quads:?}"
            );
        }
    }
}
