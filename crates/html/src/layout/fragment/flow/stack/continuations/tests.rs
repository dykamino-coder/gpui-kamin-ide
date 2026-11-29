//! The driver retains current content and never substitutes paint offsets for tokens.

use super::*;
use crate::layout::cx::BoxConstraints;
use crate::layout::fragment::flow::blocks::{content, leaf::Leaf};
use crate::layout::fragment::token::Token;
use crate::layout::fragment::token::child_space::ChildSpace;
use crate::layout::fragment::token::fc::{BlockState, FcState};
use crate::style::computed::writing_mode::WritingMode;

fn space(block: f32) -> Space {
    Space {
        inline_size: Some(200.0),
        block_size: Some(block),
        ..Space::pages()
    }
}

fn piece<F>(content: F, block_size: f32) -> Piece<F> {
    Piece {
        content,
        from: 0.0,
        block_size,
    }
}

#[test]
fn built_child_fragments_follow_each_space_without_revisiting_completed_siblings() {
    let mut visits = Vec::new();
    let fragments = fragment(
        7,
        2,
        0.0,
        &|col| space(if col == 3 { 60.0 } else { 100.0 }),
        |space, offset, input, store| {
            let child_space = ChildSpace::new(
                WritingMode::default(),
                (space.inline_size, None),
                &BoxConstraints::default(),
                space,
                offset,
            )?;
            let output = content::resume(2, &child_space, input, store, |input, at, store| {
                visits.push((input.child.index, space.block_size.unwrap(), at.offset));
                let height = if input.child.index == 0 { 70.0 } else { 180.0 };
                let output = Leaf {
                    content_block: height,
                    ..Leaf::default()
                }
                .resume(space, at.offset, input.child.token, store)?;
                let fragment = output.fragment.map(|f| f.block_size);
                Ok(content::Child {
                    advance: fragment.unwrap_or(0.0),
                    fragment,
                    next: output.next,
                    parallel: false,
                    break_before: false,
                })
            })?;
            Ok(Output {
                fragment: output.fragment.map(|f| piece(f.children, f.block_size)),
                next: output.next,
            })
        },
    )
    .unwrap();
    assert_eq!(
        visits,
        [
            (0, 100.0, 0.0),
            (1, 100.0, 70.0),
            (1, 60.0, 0.0),
            (1, 100.0, 0.0)
        ]
    );
    assert_eq!(
        fragments
            .iter()
            .map(|f| (
                f.geometry.kid,
                f.geometry.copy,
                f.geometry.col,
                f.geometry.h,
                f.space.block_size
            ))
            .collect::<Vec<_>>(),
        [
            (7, 0, 2, 100.0, Some(100.0)),
            (7, 1, 3, 60.0, Some(60.0)),
            (7, 2, 4, 90.0, Some(100.0))
        ]
    );
    assert_eq!(
        fragments.into_iter().map(|f| f.content).collect::<Vec<_>>(),
        [vec![(0, 70.0), (1, 30.0)], vec![(1, 60.0)], vec![(1, 90.0)]]
    );
}

#[test]
fn a_deferred_start_allocates_no_paint_copy() {
    let mut visits = 0;
    let fragments = fragment(4, 5, 100.0, &|_| space(100.0), |_, offset, input, store| {
        visits += 1;
        if input.is_none() {
            assert_eq!(offset, 100.0);
            let mut token = Token::new(FcState::Block(BlockState::default()));
            token.seq = 0;
            token.flags.break_before = true;
            Ok(Output {
                fragment: None,
                next: Some(store.push(token)?),
            })
        } else {
            assert!(store.get(input.unwrap()).unwrap().flags.break_before);
            assert_eq!(offset, 0.0);
            Ok(Output {
                fragment: Some(piece("built once", 20.0)),
                next: None,
            })
        }
    })
    .unwrap();
    assert_eq!(visits, 2);
    assert_eq!(fragments.len(), 1);
    assert_eq!(
        (fragments[0].geometry.copy, fragments[0].geometry.col),
        (0, 6)
    );
    assert_eq!(fragments[0].content, "built once");
}

#[test]
fn an_empty_start_cannot_defer_forever() {
    let mut visits = 0;
    let result = fragment::<()>(0, 0, 0.0, &|_| space(100.0), |_, _, _, store| {
        visits += 1;
        Ok(Output {
            fragment: None,
            next: Some(store.push(Token::new(FcState::Block(BlockState::default())))?),
        })
    });
    assert!(matches!(result, Err(Error::NoProgress)));
    assert_eq!(visits, 1);
}

#[test]
fn a_built_fragment_must_advance_the_token_sequence() {
    let mut visits = 0;
    let result = fragment(0, 0, 0.0, &|_| space(100.0), |_, _, input, store| {
        visits += 1;
        let next = match input {
            Some(token) => token,
            None => store.push(Token::new(FcState::Block(BlockState::default())))?,
        };
        Ok(Output {
            fragment: Some(piece((), 1.0)),
            next: Some(next),
        })
    });
    assert!(matches!(result, Err(Error::NoProgress)));
    assert_eq!(visits, 2);
}

#[test]
fn invalid_geometry_is_rejected_before_placement() {
    for value in [f32::NAN, f32::INFINITY, -1.0] {
        let result = fragment(0, 0, 0.0, &|_| space(100.0), |_, _, _, _| {
            Ok(Output {
                fragment: Some(piece((), value)),
                next: None,
            })
        });
        assert!(matches!(result, Err(Error::InvalidGeometry)));
        let result = fragment::<()>(0, 0, 0.0, &|_| space(value), |_, _, _, _| {
            panic!("invalid space reached an FC")
        });
        assert!(matches!(result, Err(Error::InvalidGeometry)));
    }
}

#[test]
fn an_unowned_next_token_is_rejected() {
    let mut other = TokenStore::default();
    let token = other
        .push(Token::new(FcState::Block(BlockState::default())))
        .unwrap();
    let result = fragment(0, 0, 0.0, &|_| space(100.0), |_, _, _, _| {
        Ok(Output {
            fragment: Some(piece((), 1.0)),
            next: Some(token),
        })
    });
    assert!(matches!(result, Err(Error::InvalidToken)));
}

#[test]
fn fragmentainer_index_cannot_wrap() {
    let result = fragment(0, usize::MAX, 0.0, &|_| space(100.0), |_, _, _, store| {
        Ok(Output {
            fragment: Some(piece((), 1.0)),
            next: Some(store.push(Token::new(FcState::Block(BlockState::default())))?),
        })
    });
    assert!(matches!(result, Err(Error::ResourceExhausted)));
}
