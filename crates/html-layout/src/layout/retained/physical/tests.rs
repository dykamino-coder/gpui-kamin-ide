//! Local sizes, structural paths and placements remain owned by one publication.

use super::*;
use gpui::{point, px, size};

#[test]
fn copied_references_cannot_cross_documents_or_live_generations() {
    let owner = BoxId {
        slot: 1,
        generation: 1,
    };
    let mut first = PhysicalFragments::default();
    let mut addresses = AddressBuilder::default();
    let root_address = addresses.intern(&mut first.addresses, &[7], 0);
    let root = first
        .push(
            owner,
            root_address,
            size(px(100.), px(200.)),
            None,
            point(px(10.), px(20.)),
        )
        .unwrap();
    let child_address = addresses.intern(&mut first.addresses, &[7, 3], 2);
    let child = first
        .push(
            owner,
            child_address,
            size(px(30.), px(40.)),
            Some(root),
            point(px(5.), px(6.)),
        )
        .unwrap();
    assert!(first.well_formed());
    assert_eq!(
        first.local_bounds(child),
        Some(Bounds::new(Point::default(), size(px(30.), px(40.))))
    );
    assert_eq!(
        first.bounds(child),
        Some(Bounds::new(point(px(15.), px(26.)), size(px(30.), px(40.))))
    );
    assert_eq!(
        first.structural_address(child),
        Some(vec![(7, 0), (3, 0), (2, 1)])
    );
    for mut other in [PhysicalFragments::default(), PhysicalFragments::default()] {
        let copied = child;
        assert!(other.bounds(copied).is_none());
        assert!(
            other
                .push(
                    owner,
                    0,
                    size(px(30.), px(40.)),
                    Some(root),
                    Point::default()
                )
                .is_none()
        );
        assert!(first.bounds(child).is_some());
    }
    first.placements[1].origin.x += px(1.);
    assert!(
        !first.well_formed(),
        "a changed placement cannot be published as the same output"
    );
}
