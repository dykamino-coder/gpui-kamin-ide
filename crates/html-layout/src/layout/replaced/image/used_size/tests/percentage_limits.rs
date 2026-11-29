//! CSS 2 section 10.4: natural ratio survives simultaneous max constraints.
use super::*;

#[test]
fn percentage_max_width_uses_the_actual_auto_sized_containing_block() {
    for (fraction, max_height, expected) in [
        (1.0, 900.0, (400.0, 600.0)),
        (0.5, 900.0, (200.0, 300.0)),
        (1.0, 150.0, (100.0, 150.0)),
    ] {
        let style = Computed {
            reset_box_layout: crate::style::computed::StyleGroup::new(
                crate::style::computed::ResetBoxLayout {
                    max_width: Some(Len::Pct(fraction)),
                    max_height: Some(Len::Px(max_height)),
                    ..Default::default()
                },
            ),
            ..Default::default()
        };
        let sizing = PictureSizing::new(&style, natural(1200.0, 1800.0), Some(400.0));
        let (picture, used_box) = sizing.picture();
        assert_eq!(used_box, Some(expected));
        assert_eq!(
            picture,
            Picture::Used {
                raster: expected,
                size: expected
            }
        );
    }
}
