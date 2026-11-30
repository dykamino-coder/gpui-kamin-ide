//! The composite transform of a box.

use super::*;
use gpui::{point, px, size};

/// `scale(2)` about the centre of a 10×10 box at (10, 20), on a 1.5×
/// screen, keeps the centre and doubles the distance to it; a `translate`
/// in fractions of the size and a pixel origin resolve against the box.
#[test]
fn matrix_applies_the_transform_about_its_origin_in_device_pixels() {
    let bounds = Bounds::new(point(px(10.), px(20.)), size(px(10.), px(10.)));
    let scaled = Values {
        lin: [[2., 0.], [0., 2.]],
        ..Values::NONE
    };
    let m = scaled.matrix(bounds, 1.5);
    let centre = m.apply(point(px(22.5), px(37.5)));
    assert_eq!((f32::from(centre.x), f32::from(centre.y)), (22.5, 37.5));
    let corner = m.apply(point(px(15.), px(30.)));
    assert_eq!((f32::from(corner.x), f32::from(corner.y)), (7.5, 22.5));
    let moved = Values {
        tr: [[1., 0.5, 0.], [0., 0., 0.]],
        origin_px: (Some(0.), None),
        origin: (0., 0.5),
        ..Values::NONE
    };
    let m = moved.matrix(bounds, 1.);
    let p = m.apply(point(px(10.), px(20.)));
    assert_eq!((f32::from(p.x), f32::from(p.y)), (16., 20.));
    assert_eq!(
        Values::NONE.matrix(bounds, 2.),
        TransformationMatrix::unit()
    );
}
