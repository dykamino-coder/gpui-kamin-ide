//! Resolved negative margins move following children without making a negative box.

use super::*;

#[test]
fn signed_child_advances_preserve_the_next_child_position() {
    let mut store = TokenStore::default();
    let mut offsets = Vec::new();
    let output = resume(3, &space(100.0, 0.0), None, &mut store, |input, at, _| {
        offsets.push(at.offset);
        Ok(Child {
            fragment: Some(input.child.index),
            next: None,
            advance: [20.0, -30.0, 15.0][input.child.index as usize],
            parallel: false,
            break_before: false,
        })
    })
    .unwrap();
    assert_eq!(offsets, [0.0, 20.0, -10.0]);
    assert_eq!(output.fragment.unwrap().block_size, 5.0);
    assert!(output.next.is_none());
}

#[test]
fn negative_final_advance_does_not_create_negative_consumed_size() {
    let mut store = TokenStore::default();
    let pending = Token::new(FcState::Block(BlockState::default()));
    let pending = store.push(pending).unwrap();
    let output = resume(2, &space(100.0, 0.0), None, &mut store, |input, _, _| {
        Ok(Child {
            fragment: Some(input.child.index),
            next: (input.child.index == 1).then_some(pending),
            advance: if input.child.index == 0 { 20.0 } else { -30.0 },
            parallel: false,
            break_before: false,
        })
    })
    .unwrap();
    assert_eq!(output.fragment.unwrap().block_size, 0.0);
    assert_eq!(store.get(output.next.unwrap()).unwrap().consumed, 0.0);
}
