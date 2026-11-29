//! Child FCs execute from their own tokens under each fragmentainer's geometry.

use super::*;
use crate::layout::cx::BoxConstraints;
use crate::layout::fragment::flow::blocks::leaf::Leaf;
use crate::layout::fragment::token::Space;
use crate::style::computed::writing_mode::WritingMode;

mod depth;
mod margins;

fn space(block: f32, offset: f32) -> ChildSpace {
    ChildSpace::new(
        WritingMode::default(),
        (Some(200.0), None),
        &BoxConstraints::default(),
        Space {
            block_size: Some(block),
            ..Space::pages()
        },
        offset,
    )
    .unwrap()
}

fn leaf(
    height: f32,
    input: ChildInput,
    space: &ChildSpace,
    store: &mut TokenStore,
) -> Result<Child<f32>, Error> {
    let output = Leaf {
        content_block: height,
        ..Leaf::default()
    }
    .resume(space.fragmentainer, space.offset, input.child.token, store)?;
    Ok(Child {
        advance: output.fragment.as_ref().map_or(0.0, |f| f.block_size),
        fragment: output.fragment.map(|f| f.block_size),
        next: output.next,
        parallel: false,
        break_before: false,
    })
}

#[test]
fn resized_children_resume_in_their_new_space_without_rebuilding_completed_siblings() {
    let mut store = TokenStore::default();
    let first = resume(
        2,
        &space(100.0, 0.0),
        None,
        &mut store,
        |input, at, store| {
            leaf(
                if input.child.index == 0 { 70.0 } else { 180.0 },
                input,
                at,
                store,
            )
        },
    )
    .unwrap();
    let f = first.fragment.unwrap();
    assert_eq!(f.children, [(0, 70.0), (1, 30.0)]);
    assert_eq!(f.block_size, 100.0);
    let mut visits = Vec::new();
    let second = resume(
        2,
        &space(80.0, 0.0),
        first.next,
        &mut store,
        |input, at, store| {
            visits.push(input.child.index);
            leaf(240.0, input, at, store)
        },
    )
    .unwrap();
    let f = second.fragment.unwrap();
    assert_eq!(f.children, [(1, 80.0)]);
    let parent = store.get(second.next.unwrap()).unwrap();
    assert_eq!((parent.consumed, parent.seq), (180.0, 2));
    let last = resume(
        2,
        &space(200.0, 0.0),
        second.next,
        &mut store,
        |input, at, store| {
            visits.push(input.child.index);
            leaf(240.0, input, at, store)
        },
    )
    .unwrap();
    assert_eq!(visits, [1, 1]);
    assert_eq!(last.fragment.unwrap().children, [(1, 120.0)]);
    assert!(last.next.is_none());
}

#[test]
fn nested_blocks_keep_their_own_pending_child_and_root_offset() {
    let mut store = TokenStore::default();
    let mut nested_visits = Vec::new();
    let mut root_visits = Vec::new();
    let mut build = |input: ChildInput, at: &ChildSpace, store: &mut TokenStore| {
        root_visits.push(input.child.index);
        if input.child.index != 1 {
            return leaf(
                if input.child.index == 0 { 40.0 } else { 10.0 },
                input,
                at,
                store,
            );
        }
        let output = resume(2, at, input.child.token, store, |input, at, store| {
            nested_visits.push((input.child.index, at.offset));
            leaf(
                if input.child.index == 0 { 80.0 } else { 70.0 },
                input,
                at,
                store,
            )
        })?;
        let advance = output.fragment.as_ref().map_or(0.0, |f| f.block_size);
        Ok(Child {
            fragment: output.fragment.map(|f| f.block_size),
            next: output.next,
            advance,
            parallel: false,
            break_before: false,
        })
    };
    let first = resume(3, &space(100.0, 0.0), None, &mut store, &mut build).unwrap();
    assert_eq!(first.fragment.unwrap().children, [(0, 40.0), (1, 60.0)]);
    let last = resume(3, &space(100.0, 0.0), first.next, &mut store, &mut build).unwrap();
    assert_eq!(last.fragment.unwrap().children, [(1, 90.0), (2, 10.0)]);
    assert!(last.next.is_none());
    assert_eq!(root_visits, [0, 1, 1, 2]);
    assert_eq!(nested_visits, [(0, 40.0), (0, 0.0), (1, 20.0)]);
}

#[test]
fn fixed_height_overflow_continues_without_advancing_the_normal_flow_again() {
    let mut store = TokenStore::default();
    let mut visits = Vec::new();
    let mut build = |input: ChildInput, at: &ChildSpace, store: &mut TokenStore| {
        let index = input.child.index;
        let continued = input.parallel;
        visits.push(index);
        let mut output = leaf(if index == 0 { 250.0 } else { 40.0 }, input, at, store)?;
        if index == 0 {
            output.parallel = true;
            output.advance = if continued { 0.0 } else { 20.0 };
        }
        Ok(output)
    };
    let first = resume(2, &space(100.0, 0.0), None, &mut store, &mut build).unwrap();
    assert_eq!(first.fragment.unwrap().block_size, 60.0);
    let parent = store.get(first.next.unwrap()).unwrap();
    assert!(parent.at_block_end);
    let second = resume(2, &space(100.0, 0.0), first.next, &mut store, &mut build).unwrap();
    assert_eq!(second.fragment.unwrap().block_size, 0.0);
    let parent = store.get(second.next.unwrap()).unwrap();
    assert_eq!((parent.consumed, parent.seq), (60.0, 2));
    assert!(parent.at_block_end);
    let last = resume(2, &space(100.0, 0.0), second.next, &mut store, &mut build).unwrap();
    assert_eq!(last.fragment.unwrap().children, [(0, 50.0)]);
    assert!(last.next.is_none());
    assert_eq!(visits, [0, 1, 0, 0]);
}

#[test]
fn deferred_start_does_not_count_an_empty_parent_fragment() {
    let mut store = TokenStore::default();
    let first = resume(
        1,
        &space(100.0, 100.0),
        None,
        &mut store,
        |input, at, store| leaf(250.0, input, at, store),
    )
    .unwrap();
    assert!(first.fragment.is_none());
    let parent = store.get(first.next.unwrap()).unwrap();
    assert_eq!((parent.seq, parent.consumed), (0, 0.0));
    assert!(parent.flags.break_before);
    let second = resume(
        1,
        &space(100.0, 0.0),
        first.next,
        &mut store,
        |input, at, store| leaf(250.0, input, at, store),
    )
    .unwrap();
    assert_eq!(second.fragment.unwrap().block_size, 100.0);
    let parent = store.get(second.next.unwrap()).unwrap();
    assert_eq!((parent.seq, parent.consumed), (1, 100.0));
    assert!(!parent.flags.break_before);
}
