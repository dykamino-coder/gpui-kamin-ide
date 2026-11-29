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

/// The element is built, measured by a copy (`ProbeMeasure`) and kept
/// (`KeptSlot`) in every frame, so its size counts three times per paragraph.
/// Rare fields live out of line (`scroll_owner`, `fragment`, `strut_run`:
/// 272 of 1592 bytes inline); a new inline field must earn its place against
/// this bound, as rustc's `static_assert_size!` guards its hot types.
#[test]
fn a_paragraph_element_stays_within_its_size() {
    assert!(
        std::mem::size_of::<Paragraph>() <= 1320,
        "{}",
        std::mem::size_of::<Paragraph>()
    );
}
