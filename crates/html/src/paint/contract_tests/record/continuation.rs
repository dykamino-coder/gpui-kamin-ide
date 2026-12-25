//! Continuation records retain subtree transforms; copies supply ancestor transforms.

use super::*;
use crate::layout::fragment::paint_source::{Nested, SourceSlices};
use crate::paint::coordinator::segments as consumer;
use gpui::{PaintSegment, PaintSegmentId, PaintSegmentSlice, TransformationMatrix, canvas};
use std::{collections::HashMap, rc::Rc};

#[test]
fn continuation_capture_excludes_ancestor_transform_and_keeps_descendant_transform() {
    for density in [1., 1.25, 2.] {
        super::super::draw_at_scale(Some(density), move || {
            canvas(
                |_, _, _| (),
                move |_, (), window, cx| {
                    let extent = rect(-200., -200., 600., 600.);
                    let route = PaintSegment {
                        id: PaintSegmentId(1),
                        ordinal: 0,
                        source: point(px(0.), px(0.)),
                        destination: point(px(0.), px(0.)),
                    };
                    let routes: Rc<[_]> = Rc::from([route]);
                    let slices: Rc<[_]> = Rc::from([PaintSegmentSlice {
                        placement: route,
                        source_clip: extent,
                    }]);
                    let local = TransformationMatrix {
                        rotation_scale: [[1., 0.25], [0., 1.]],
                        translation: [3. * density, 4. * density],
                    };
                    // Inversion is not needed: a collapsed ancestor still
                    // leaves a reusable source record for another fragment.
                    for ancestor in [
                        TransformationMatrix {
                            rotation_scale: [[1., 0.], [0., 2.]],
                            translation: [0., -40. * density],
                        },
                        TransformationMatrix {
                            rotation_scale: [[-1., 0.], [0., -1.]],
                            translation: [50. * density, 77. * density],
                        },
                        TransformationMatrix {
                            rotation_scale: [[0., 0.], [0., 0.]],
                            translation: [0., 0.],
                        },
                    ] {
                        let mut admission = SourceSlices::default();
                        admission.nested.insert(
                            7,
                            Rc::new(Nested {
                                extent,
                                routes: routes.clone(),
                                families: HashMap::from([(7, slices.clone())]),
                                boxes: HashMap::new(),
                                bare: Rc::from([route.id]),
                                presentations: HashMap::new(),
                            }),
                        );
                        let (_, bare) = consumer::record(
                            extent,
                            routes.clone(),
                            admission,
                            window,
                            cx,
                            |window, cx| {
                                window.with_transformation_masked(ancestor, |window| {
                                    consumer::node(
                                        7,
                                        None,
                                        point(px(0.), px(0.)),
                                        window,
                                        cx,
                                        |window, _| {
                                            window.with_transformation_masked(local, |window| {
                                                quad(window, rect(10., 20., 15., 25.));
                                            });
                                        },
                                    );
                                })
                            },
                        )
                        .unwrap();
                        let records = bare.get(route.id, 7);
                        assert_eq!(records.len(), 1);
                        let quads = &records[0].0.scene().quads;
                        assert_eq!(quads.len(), 1);
                        assert_eq!(quads[0].transformation, local);
                    }
                },
            )
        });
    }
}
