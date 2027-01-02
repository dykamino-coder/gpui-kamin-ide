//! Test support: the rectangles a frame painted in one color.

/// Physical rectangles `[x, y, width, height]` of the quads painted in
/// `color` after three frames, in CSS pixels.
pub(super) fn painted_rects(cx: &mut gpui::VisualTestContext, color: u32) -> Vec<[f32; 4]> {
    for _ in 0..3 {
        super::tests::frame(cx);
    }
    current_rects(cx, color)
}

/// Read the frame under test without giving the document another draw.
pub(super) fn current_rects(cx: &mut gpui::VisualTestContext, color: u32) -> Vec<[f32; 4]> {
    cx.update(|window, _| {
        let scale = window.scale_factor();
        window
            .painted_quads()
            .iter()
            .filter(|q| q.background == gpui::rgb(color).into())
            .map(|q| {
                [
                    q.bounds.origin.x.0 / scale,
                    q.bounds.origin.y.0 / scale,
                    q.bounds.size.width.0 / scale,
                    q.bounds.size.height.0 / scale,
                ]
            })
            .collect()
    })
}
