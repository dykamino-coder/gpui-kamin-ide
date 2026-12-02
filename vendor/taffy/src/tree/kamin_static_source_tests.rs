//! KaminIDE patch: an out-of-flow box placed by its containing block's positioning pass at the
//! static position of a laid-out in-flow source (`KaminStaticSource`).

use crate::style_helpers::*;
use crate::{
    AlignmentSafety, AxisStaticAlign, AxisStaticEdge, Display, FlexDirection, KaminStaticAxis,
    KaminStaticSource, NodeId, Point, Position, Rect, Size, Style, TaffyTree,
};

fn axis(at: f32, whole: bool, keyword: AxisStaticEdge) -> KaminStaticAxis {
    KaminStaticAxis {
        at,
        whole,
        align: AxisStaticAlign { keyword, safety: AlignmentSafety::Default, fallback: keyword },
    }
}

fn column(padding: f32) -> Style {
    Style {
        display: Display::Flex,
        flex_direction: FlexDirection::Column,
        padding: Rect { left: length(padding), right: length(padding), top: length(padding), bottom: length(padding) },
        ..Style::DEFAULT
    }
}

/// root(padding 5) > [wrapper(padding 10) > [spacer(30), source(0)], abs(40x20)]
fn tree(width: f32) -> (TaffyTree<()>, [NodeId; 5]) {
    let mut tree: TaffyTree<()> = TaffyTree::new();
    let spacer = tree.new_leaf(Style { size: Size { width: auto(), height: length(30.0) }, ..Style::DEFAULT }).unwrap();
    let source = tree.new_leaf(Style { size: Size { width: auto(), height: length(0.0) }, ..Style::DEFAULT }).unwrap();
    let wrapper = tree.new_with_children(column(10.0), &[spacer, source]).unwrap();
    let abs = tree
        .new_leaf(Style {
            position: Position::Absolute,
            size: Size { width: length(40.0), height: length(20.0) },
            ..Style::DEFAULT
        })
        .unwrap();
    let root = tree
        .new_with_children(
            Style { size: Size { width: length(width), height: length(100.0) }, ..column(5.0) },
            &[wrapper, abs],
        )
        .unwrap();
    (tree, [root, wrapper, spacer, source, abs])
}

fn place(tree: &mut TaffyTree<()>, root: NodeId, abs: NodeId) -> Point<f32> {
    tree.compute_layout(root, Size::MAX_CONTENT).unwrap();
    tree.unrounded_layout(abs).location
}

#[test]
fn nested_source_gives_the_static_position_in_layout() {
    let (mut tree, [root, _, _, source, abs]) = tree(200.0);
    let start = KaminStaticSource {
        source,
        measured: None,
        x: axis(0.0, false, AxisStaticEdge::Start),
        y: axis(0.0, false, AxisStaticEdge::Start),
    };
    tree.kamin_set_static_source(abs, Some(start));
    // Source in the root: wrapper (5, 5) + padding 10 + spacer 30.
    assert_eq!(place(&mut tree, root, abs), Point { x: 15.0, y: 45.0 });
    assert!(tree.kamin_static_source_applied(abs));
    // Inline end of an rtl line: the box hangs from the source's end by its end edge.
    tree.kamin_set_static_source(abs, Some(KaminStaticSource { x: axis(1.0, false, AxisStaticEdge::End), ..start }));
    assert_eq!(place(&mut tree, root, abs), Point { x: 15.0 + 170.0 - 40.0, y: 45.0 });
    // Self-alignment in the static-position rectangle.
    tree.kamin_set_static_source(abs, Some(KaminStaticSource { x: axis(0.0, true, AxisStaticEdge::Center), ..start }));
    assert_eq!(place(&mut tree, root, abs), Point { x: 15.0 + (170.0 - 40.0) / 2.0, y: 45.0 });
}

#[test]
fn relayout_follows_the_containing_block_and_the_source() {
    let (mut tree, [root, _, spacer, source, abs]) = tree(200.0);
    let end = KaminStaticSource {
        source,
        measured: None,
        x: axis(1.0, false, AxisStaticEdge::End),
        y: axis(0.0, false, AxisStaticEdge::Start),
    };
    tree.kamin_set_static_source(abs, Some(end));
    assert_eq!(place(&mut tree, root, abs).x, 145.0);
    // The same source again leaves the layout clean.
    tree.kamin_set_static_source(abs, Some(end));
    assert!(!tree.dirty(abs).unwrap());
    // The containing block grows: the positioning pass runs again on the new flow.
    let mut style = tree.style(root).unwrap().clone();
    style.size.width = length(300.0);
    tree.set_style(root, style).unwrap();
    assert_eq!(place(&mut tree, root, abs).x, 245.0);
    // Another source (DOM change before the box) dirties the box and its containing block.
    tree.kamin_set_static_source(abs, Some(KaminStaticSource { source: spacer, ..end }));
    assert!(tree.dirty(root).unwrap());
    assert_eq!(place(&mut tree, root, abs), Point { x: 245.0, y: 15.0 });
    // The geometry is final after layout: no paint step moves the box.
    assert_eq!(tree.kamin_static_source(abs).map(|s| s.source), Some(spacer));
}

#[test]
fn removed_source_falls_back_to_the_candidate() {
    let (mut tree, [root, wrapper, _, source, abs]) = tree(200.0);
    tree.kamin_set_static_source(
        abs,
        Some(KaminStaticSource {
            source,
            measured: None,
            x: axis(0.0, false, AxisStaticEdge::Start),
            y: axis(0.0, false, AxisStaticEdge::Start),
        }),
    );
    assert_eq!(place(&mut tree, root, abs).y, 45.0);
    tree.remove_child(wrapper, source).unwrap();
    tree.remove(source).unwrap();
    // The box's own candidate: after the wrapper, at the end of the root's flow.
    let fallback = place(&mut tree, root, abs);
    assert_eq!(fallback.x, 5.0);
    assert!(!tree.kamin_static_source_applied(abs));
    // Removing the box drops its entry.
    tree.remove(abs).unwrap();
    assert!(tree.kamin_static_source(abs).is_none());
}

#[test]
fn a_measured_rectangle_inside_the_source_is_the_static_position() {
    let (mut tree, [root, _, _, source, abs]) = tree(200.0);
    // The source's measurement published rectangle 3 at (12, 4) in units of half a layout unit.
    tree.set_node_context(source, Some(())).unwrap();
    tree.kamin_set_measured_static_reader(Some(|_: &(), key| (key == 3).then_some([12.0, 4.0, 0.0, 8.0])));
    let measured = Some(crate::KaminMeasuredStatic { key: 3, scale: 0.5 });
    let start = axis(0.0, false, AxisStaticEdge::Start);
    tree.kamin_set_static_source(abs, Some(KaminStaticSource { source, measured, x: start, y: start }));
    assert_eq!(place(&mut tree, root, abs), Point { x: 15.0 + 6.0, y: 45.0 + 2.0 });
    assert!(tree.kamin_static_source_applied(abs));
    // A rectangle the measurement did not publish leaves the box at its own candidate.
    let measured = Some(crate::KaminMeasuredStatic { key: 4, scale: 0.5 });
    tree.kamin_set_static_source(abs, Some(KaminStaticSource { source, measured, x: start, y: start }));
    assert_eq!(place(&mut tree, root, abs).x, 5.0);
    assert!(!tree.kamin_static_source_applied(abs));
}