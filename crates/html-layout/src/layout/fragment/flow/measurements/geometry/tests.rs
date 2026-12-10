//! Published geometry reconnects nested growth without retaining a previous flow.

use super::*;
use crate::layout::fragment::flow::FlowNode;
use crate::layout::fragment::types::StackAxis;

#[test]
fn nested_growth_is_detached_and_restored_at_its_context_address() {
    let source = FlowMeasure::for_lines();
    let child = source.context_path(&[3, 8]).unwrap();
    let node = FlowNode::new(child, StackAxis::Horizontal);
    *node.growth.borrow_mut() = vec![2., 7.];
    let mut geometry = FlowGeometry::default();
    geometry.line_pushes.push(LinePush {
        at: 5.,
        line: 1,
        growth: node.growth.clone(),
    });
    geometry.float_leads.push((
        42,
        LinePush {
            at: 4.,
            line: 0,
            growth: node.growth.clone(),
        },
    ));
    let frozen = FrozenGeometry::capture(&geometry, Some(&source));
    assert!(frozen.matches(&geometry, Some(&source)));
    *node.growth.borrow_mut() = vec![99.];
    assert!(!frozen.matches(&geometry, Some(&source)));
    let target = FlowMeasure::for_lines();
    let restored = frozen.restore(Some(&target));
    let target_child = target.context_path(&[3, 8]).unwrap();
    let growth = target_child.paragraphs.borrow()[0].clone();
    assert!(Rc::ptr_eq(&restored.line_pushes[0].growth, &growth));
    assert!(Rc::ptr_eq(&restored.float_leads[0].1.growth, &growth));
    assert!(!Rc::ptr_eq(&growth, &node.growth));
    assert!(frozen.matches(&restored, Some(&target)));
    assert!(restored.line_pushes[0].grow(3.));
    assert_eq!(*growth.borrow(), [2., 10.]);
    assert_eq!(*node.growth.borrow(), [99.]);
    assert!(!frozen.matches(&restored, Some(&target)));
}

#[test]
fn a_growth_input_without_a_flow_address_refuses_publication() {
    let flow = FlowMeasure::for_lines();
    let mut geometry = FlowGeometry::default();
    geometry.line_pushes.push(LinePush {
        at: 0.,
        line: 0,
        growth: Rc::default(),
    });
    let frozen = FrozenGeometry::capture(&geometry, Some(&flow));
    assert!(!frozen.matches(&geometry, Some(&flow)));
}
