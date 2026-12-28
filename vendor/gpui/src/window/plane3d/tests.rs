use super::*;
use crate::{TestAppContext, canvas, fill, prelude::*, px, red};

/// A 3D context of two crossing planes: a turned one painting nothing (an
/// empty `preserve-3d` container) and a flat painted one buffered under an
/// identity homography.
struct Crossing;

const SIDE: f32 = 100.0;

fn spec(full: [[f32; 4]; 4]) -> PlaneSpec {
    PlaneSpec {
        raster: TransformationMatrix::unit(),
        projection: Some([1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]),
        full,
        outer: TransformationMatrix::unit(),
        rect: (0.0, 0.0, SIDE, SIDE),
        masked: false,
        build: None,
    }
}

impl Render for Crossing {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        canvas(
            |_, _, _| {},
            |_, _, window, _| {
                window.paint_plane_context(|window| {
                    // Turned about the vertical line x = 50 (z = x - 50, not
                    // edge-on): it crosses the flat plane there.
                    let turned = [[0.5, 0.0, 0.0, 25.0], [0.0, 1.0, 0.0, 0.0], [1.0, 0.0, 0.0, -50.0], [0.0, 0.0, 0.0, 1.0]];
                    window.paint_plane(spec(turned), |_| {});
                    let flat = [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]];
                    window.paint_plane(spec(flat), |window| {
                        window.paint_quad(fill(Bounds::new(point(px(0.), px(0.)), size(px(SIDE), px(SIDE))), red()));
                    });
                });
            },
        )
        .size(px(200.))
    }
}

/// A plane that paints nothing gets no buffer and no composite, and does not
/// split the plane it crosses: the painted plane stays one piece.
#[crate::test]
fn a_plane_painting_nothing_neither_composites_nor_splits_another(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Crossing);
    cx.run_until_parked();
    window
        .update(cx, |_, window, _| {
            let scene = &window.rendered_frame.scene;
            assert_eq!(scene.groups.len(), 1, "one buffer: the painted plane's");
            assert_eq!(scene.surfaces.len(), 1, "one composite of one piece");
            assert_eq!(scene.surfaces[0].fragment, 0);
        })
        .unwrap();
}

/// A group is as large as the blurred shadow in it, not as its rectangle: the
/// tail was cut off along straight lines.
#[gpui::test]
fn a_shadow_is_covered_with_its_blurred_tail(cx: &mut TestAppContext) {
    let cx = cx.add_empty_window();
    let shadow = |inset| crate::BoxShadow {
        color: crate::black(),
        offset: point(px(0.), px(8.)),
        blur_radius: px(10.),
        spread_radius: px(0.),
        inset,
    };
    let ink = |inset, cx: &mut crate::VisualTestContext| {
        let ink = std::rc::Rc::new(std::cell::Cell::new(None));
        let found = ink.clone();
        cx.draw(Point::default(), size(px(200.), px(200.)), move |_, _| {
            canvas(
                |_, _, _| {},
                move |_, _, window, _| {
                    let at = Bounds::new(point(px(60.), px(60.)), size(px(80.), px(40.)));
                    let shadows = [shadow(inset)];
                    window.paint_drop_shadows(at, Default::default(), &shadows);
                    window.paint_inset_shadows(at, Default::default(), &shadows);
                    let scale = window.scale_factor();
                    let ink = ink_bounds(&window.next_frame.scene, TransformationMatrix::unit());
                    found.set(ink.map(|(x0, y0, x1, y1)| [x0, y0, x1, y1].map(|v| v / scale)));
                },
            )
        });
        ink.get()
    };
    assert_eq!(ink(false, cx), Some([30., 38., 170., 138.]));
    assert_eq!(ink(true, cx), Some([60., 60., 140., 100.]));
}
