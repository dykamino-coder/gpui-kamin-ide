//! Tests of the kept paragraph's atom paths and slot (`super`).

use super::*;

#[test]
fn atom_paths_are_ranges_of_one_buffer() {
    let atoms = KeptAtoms {
        keys: vec![7, 9, 11],
        path: vec![0, 2, 1, 5, 3],
        ends: vec![2, 4, 5],
    };
    assert_eq!(atoms.path_of(0), &[0, 2]);
    assert_eq!(atoms.path_of(1), &[1, 5]);
    assert_eq!(atoms.path_of(2), &[3]);
}

#[test]
fn an_empty_slot_is_not_filled() {
    let slot = KeptSlot::default();
    assert!(!slot.is_filled());
    assert!(slot.take().is_none());
}

#[test]
fn a_paint_record_releases_fragment_flow_without_becoming_layout_reusable() {
    use crate::layout::fragment::flow::FlowMeasure;
    use crate::layout::fragment::types::StackAxis;

    let flow = Rc::new(FlowMeasure::for_lines());
    let weak = Rc::downgrade(&flow);
    let mut p = Paragraph::empty().fragment_flow(Some(flow), StackAxis::Horizontal, (1, 1));
    let slot = Rc::new(KeptSlot::default());
    assert!(!p.keep_into(slot.clone(), KeptAtoms::default()));
    assert!(p.keep_paint_into(slot.clone()));
    assert!(weak.upgrade().is_some());
    p.keep_painted();
    let kept = slot.take().expect("paint inputs retained");
    assert!(kept.fragment.is_none());
    assert!(kept.fragments.is_none());
    assert!(
        weak.upgrade().is_none(),
        "frame flow must not outlive its paint"
    );
}
