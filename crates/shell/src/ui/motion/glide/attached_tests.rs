//! The row panel damages only the band it occupies at the current scale.

use super::*;

#[test]
fn masked_backdrop_only_damages_the_swept_strip() {
    let rect = |x, y, w, h| Bounds::new(gpui::point(px(x), px(y)), gpui::size(px(w), px(h)));
    let area = rect(300., 360., 90., 32.).dilate(px(crate::ui::shadows::MINI_BLEED));
    for scale in [1., 1.25, 1.5] {
        let effect = Effect {
            sample: Rc::new(|| Sample {
                y: -44.,
                follows_row: true,
                ..Default::default()
            }),
            scale,
            left: 300.,
            footprint: Default::default(),
            area: area.scale(scale),
        };
        let reached = effect
            .reach(rect(0., 0., 1920., 1080.).scale(scale))
            .unwrap();
        assert!(reached.size.width <= area.size.width.scale(scale));
        assert!(reached.size.height < px(220.).scale(scale));
        assert!(reached.origin.y <= (area.origin.y - px(44.)).scale(scale));
        assert!(reached.bottom() >= area.bottom().scale(scale));
        let (frame, _) = effect.clip().unwrap();
        let expected = area.size.scale(scale);
        assert!(
            frame.size.width >= expected.width
                && frame.size.width < expected.width + ScaledPixels(2.)
        );
        assert!(frame.size.height >= expected.height);
        assert!(frame.size.height < expected.height + ScaledPixels(2.));
        assert!(frame.size.height <= px(86.).scale(scale));
        let top = (area.top() - px(44.)).scale(scale);
        assert_eq!(frame.top(), ScaledPixels(top.0.floor()));
    }
}
