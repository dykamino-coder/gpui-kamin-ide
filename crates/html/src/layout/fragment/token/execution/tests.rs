//! Pending child visitation and suspension preserve normal and parallel cursors.

use super::*;
use crate::layout::fragment::token::fc::FcState;
use crate::layout::fragment::token::{Token, TokenStore};

fn token(store: &mut TokenStore) -> TokenId {
    store
        .push(Token::new(FcState::Block(BlockState::default())))
        .unwrap()
}

#[test]
fn completed_children_are_not_built_and_pending_children_run_once() {
    let mut store = TokenStore::default();
    let float = token(&mut store);
    let normal = token(&mut store);
    let previous = BlockState {
        child_idx: 3,
        child: Some(normal),
        parallel: vec![ChildToken {
            idx: 1,
            token: float,
        }],
        ..BlockState::default()
    };
    let mut visited = Vec::new();
    let out = execute(5, &previous, false, |input| {
        let child = input.child;
        visited.push((child.index, child.token));
        Ok(ChildOutput {
            fragment: Some(child.index),
            next: None,
            parallel: input.parallel,
            break_before: false,
        })
    })
    .unwrap();
    assert_eq!(visited, [(1, Some(float)), (3, Some(normal)), (4, None)]);
    assert_eq!(out.fragments, [(1, 1), (3, 3), (4, 4)]);
    assert!(out.seen_all);
    assert_eq!(out.state.child_idx, 5);
    assert!(out.state.parallel.is_empty());
}

#[test]
fn a_normal_break_does_not_begin_following_children() {
    let mut store = TokenStore::default();
    let next = token(&mut store);
    let mut visited = Vec::new();
    let out = execute(4, &BlockState::default(), false, |input| {
        let child = input.child;
        visited.push(child.index);
        Ok(ChildOutput::<()> {
            fragment: None,
            next: (child.index == 1).then_some(next),
            parallel: false,
            break_before: false,
        })
    })
    .unwrap();
    assert_eq!(visited, [0, 1]);
    assert_eq!(out.state.child_idx, 1);
    assert_eq!(out.state.child, Some(next));
    assert!(!out.seen_all);
}

#[test]
fn fixed_box_overflow_keeps_running_after_normal_content_finishes() {
    let mut store = TokenStore::default();
    let overflow = token(&mut store);
    let first = execute(2, &BlockState::default(), false, |input| {
        let child = input.child;
        Ok(ChildOutput::<()> {
            fragment: None,
            next: (child.index == 0).then_some(overflow),
            parallel: child.index == 0,
            break_before: false,
        })
    })
    .unwrap();
    assert!(first.seen_all);
    assert_eq!(first.state.child_idx, 2);
    let mut visited = Vec::new();
    let last = execute(2, &first.state, first.seen_all, |input| {
        let child = input.child;
        assert!(input.parallel);
        visited.push(child.index);
        Ok(ChildOutput::<()> {
            fragment: None,
            next: None,
            parallel: true,
            break_before: false,
        })
    })
    .unwrap();
    assert_eq!(visited, [0]);
    assert!(last.seen_all);
    assert!(last.state.parallel.is_empty());
}

#[test]
fn a_resized_parallel_flow_cannot_reopen_the_finished_normal_box() {
    let mut store = TokenStore::default();
    let pending = token(&mut store);
    let next = token(&mut store);
    let previous = BlockState {
        child_idx: 4,
        parallel: vec![ChildToken {
            idx: 1,
            token: pending,
        }],
        ..BlockState::default()
    };
    let out = execute(4, &previous, true, |input| {
        assert!(input.parallel);
        Ok(ChildOutput::<()> {
            fragment: None,
            next: Some(next),
            parallel: false,
            break_before: false,
        })
    })
    .unwrap();
    assert!(out.seen_all);
    assert_eq!(out.state.child_idx, 4);
    assert_eq!(out.state.child, None);
    assert_eq!(
        out.state.parallel,
        [ChildToken {
            idx: 1,
            token: next
        }]
    );
}

#[test]
fn all_children_have_started_when_the_last_child_splits() {
    let mut store = TokenStore::default();
    let next = token(&mut store);
    let out = execute(1, &BlockState::default(), false, |_| {
        Ok(ChildOutput::<()> {
            fragment: None,
            next: Some(next),
            parallel: false,
            break_before: false,
        })
    })
    .unwrap();
    assert!(out.seen_all);
    assert_eq!(out.state.child_idx, 0);
    assert_eq!(out.state.child, Some(next));
    assert!(ChildCursor::new(1, &out.state, true).is_ok());
}

#[test]
fn a_boundary_break_does_not_start_the_next_child_or_lose_parallel_flows() {
    let mut store = TokenStore::default();
    let overflow = token(&mut store);
    let first = execute(3, &BlockState::default(), false, |input| {
        Ok(ChildOutput::<()> {
            fragment: None,
            next: (input.child.index == 0).then_some(overflow),
            parallel: input.child.index == 0,
            break_before: input.child.index == 1,
        })
    })
    .unwrap();
    assert!(!first.seen_all);
    assert_eq!(first.state.child_idx, 1);
    assert_eq!(first.state.child, None);
    let mut visits = Vec::new();
    let last = execute(3, &first.state, first.seen_all, |input| {
        visits.push((input.child.index, input.child.token));
        Ok(ChildOutput::<()> {
            fragment: None,
            next: None,
            parallel: input.parallel,
            break_before: false,
        })
    })
    .unwrap();
    assert_eq!(visits, [(0, Some(overflow)), (1, None), (2, None)]);
    assert!(last.seen_all);
    assert!(last.state.parallel.is_empty());
}

#[test]
fn a_boundary_break_cannot_drop_an_existing_child_continuation() {
    let mut store = TokenStore::default();
    let child = token(&mut store);
    let previous = BlockState {
        child: Some(child),
        ..BlockState::default()
    };
    let result = execute(1, &previous, true, |_| {
        Ok(ChildOutput::<()> {
            fragment: None,
            next: None,
            parallel: false,
            break_before: true,
        })
    });
    assert!(matches!(result, Err(Error::InvalidToken)));
}

#[test]
fn suspended_parent_requires_a_child_result_before_another_request() {
    let mut session = Session::<u32>::new(2, BlockState::default(), false).unwrap();
    assert_eq!(session.next().unwrap().unwrap().child.index, 0);
    assert!(matches!(session.next(), Err(Error::InvalidToken)));
    session
        .accept(ChildOutput {
            fragment: Some(10),
            next: None,
            parallel: false,
            break_before: false,
        })
        .unwrap();
    assert_eq!(session.next().unwrap().unwrap().child.index, 1);
    assert!(matches!(session.finish(), Err(Error::InvalidToken)));
}
