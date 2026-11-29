//! Child axes preserve original percentage bases and retained width dependencies.

use super::*;
use std::{cell::Cell, rc::Rc};

#[test]
fn invalid_fragmentainer_dimensions_are_rejected_at_the_child_boundary() {
    for invalid in [f32::NAN, f32::INFINITY, -1.0] {
        for inline in [false, true] {
            let mut root = Space::pages();
            if inline {
                root.inline_size = Some(invalid);
            } else {
                root.block_size = Some(invalid);
            }
            assert!(matches!(
                ChildSpace::new(
                    WritingMode::default(),
                    (Some(100.0), None),
                    &BoxConstraints::default(),
                    root,
                    0.0,
                ),
                Err(Error::InvalidGeometry)
            ));
        }
    }
}

#[test]
fn orthogonal_child_keeps_root_fragmentation_axis_and_percentage_basis() {
    let mut parent = BoxConstraints::default();
    parent.set_cb_width(Some(240.0));
    parent.avail_h = Some(360.0);
    let root = Space {
        inline_size: Some(240.0),
        block_size: Some(100.0),
        ..Space::pages()
    };
    let child = ChildSpace::new(
        WritingMode::new(true, true, false, false),
        (Some(220.0), Some(80.0)),
        &parent,
        root,
        35.0,
    )
    .unwrap();
    assert_eq!(
        child.available,
        LogicalSize {
            inline: Some(80.0),
            block: Some(220.0)
        }
    );
    assert_eq!(
        LogicalSize {
            inline: child.percentage_inline(),
            block: child.percentage_block()
        },
        LogicalSize {
            inline: Some(360.0),
            block: Some(240.0)
        }
    );
    assert_eq!(child.fragmentainer, root);
    assert_eq!(child.remaining(), Some(65.0));
    assert_eq!(
        child.fragment_available(),
        LogicalSize {
            inline: Some(65.0),
            block: Some(240.0)
        }
    );
    assert_eq!(child.parent(), &parent);
}

#[test]
fn vertical_root_limits_the_horizontal_child_inline_axis() {
    let child = ChildSpace::new(
        WritingMode::default(),
        (Some(900.0), Some(400.0)),
        &BoxConstraints::default(),
        Space {
            wm: WritingMode::new(true, true, false, false),
            inline_size: Some(220.0),
            block_size: Some(120.0),
            ..Space::pages()
        },
        25.0,
    )
    .unwrap();
    assert_eq!(
        child.fragment_available(),
        LogicalSize {
            inline: Some(95.0),
            block: Some(220.0)
        }
    );
    assert_eq!(
        child.available,
        LogicalSize {
            inline: Some(900.0),
            block: Some(400.0)
        }
    );
    assert_eq!(
        child.at_offset(130.0).unwrap().fragment_available().inline,
        Some(0.0)
    );
}

#[test]
fn reading_the_percentage_basis_keeps_parent_width_dependencies() {
    let mut parent = BoxConstraints::default();
    parent.set_cb_width(Some(240.0));
    let read = Rc::new(Cell::new(false));
    parent.track_widths(read.clone());
    let child = ChildSpace::new(
        WritingMode::default(),
        (Some(100.0), None),
        &parent,
        Space::pages(),
        0.0,
    )
    .unwrap();
    assert!(!read.get());
    assert_eq!(child.percentage_inline(), Some(240.0));
    assert!(read.get());
}

#[test]
fn orthogonal_inline_percentage_does_not_read_a_width() {
    let mut parent = BoxConstraints::default();
    parent.set_cb_width(Some(240.0));
    parent.avail_h = Some(360.0);
    let read = Rc::new(Cell::new(false));
    parent.track_widths(read.clone());
    let child = ChildSpace::new(
        WritingMode::new(true, true, false, false),
        (Some(100.0), Some(80.0)),
        &parent,
        Space::pages(),
        0.0,
    )
    .unwrap();
    assert_eq!(child.percentage_inline(), Some(360.0));
    assert!(!read.get());
    assert_eq!(child.percentage_block(), Some(240.0));
    assert!(read.get());
}
