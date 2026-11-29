//! A root FC owns its continuation and retains its output outside the placement plan.
use super::{Measurement, Space, fill_continued};
use crate::layout::fragment::flow::{blocks::leaf::Leaf, fragment_leaf_with_space};
use crate::layout::fragment::token::{self, Error};
use crate::layout::fragment::types::Kid;

fn page(block: f32) -> token::Space {
    token::Space {
        inline_size: Some(200.0),
        block_size: Some(block),
        ..token::Space::pages()
    }
}

#[test]
fn root_consumer_retains_output_and_actual_space_beyond_the_copy_limit() {
    let kids = [40.0, 180.0, 20.0].map(|h| Kid {
        h,
        ..Kid::default()
    });
    let mut calls = Vec::new();
    let mut retained = Vec::new();
    let (pages, _, plan) = fill_continued(
        &kids,
        &|col| page(if col == 1 { 60.0 } else { 100.0 }),
        Space::pages(1),
        &mut (),
        &mut |_, kid, col, offset, spaces| {
            calls.push((kid, col, offset));
            if kid != 1 {
                return Ok(None);
            }
            let fragments = fragment_leaf_with_space(
                &|_| Leaf {
                    content_block: 180.0,
                    ..Leaf::default()
                },
                kid,
                col,
                offset,
                spaces,
            )?;
            let geometry = fragments.iter().map(|f| f.geometry).collect();
            retained = fragments;
            Ok(Some(geometry))
        },
        &mut |_, _| Measurement::default(),
    )
    .unwrap();
    assert_eq!(pages, 3);
    assert_eq!(calls, [(0, 0, 0.0), (1, 0, 40.0), (2, 2, 60.0)]);
    assert_eq!(retained.len(), 3);
    for part in &retained {
        let placed = plan
            .iter()
            .find(|f| f.kid == 1 && f.copy == part.geometry.copy)
            .unwrap();
        assert_eq!(
            (placed.col, placed.y, placed.from, placed.h),
            (
                part.geometry.col,
                part.geometry.y,
                part.geometry.from,
                part.geometry.h
            )
        );
        assert_eq!(part.geometry.from, part.content.from);
        assert_eq!(part.geometry.h, part.content.block_size);
        assert_eq!(
            part.space.block_size,
            Some(if part.geometry.col == 1 { 60.0 } else { 100.0 })
        );
    }
    assert_eq!(
        plan.last().map(|f| (f.kid, f.col, f.y, f.h)),
        Some((2, 2, 60.0, 20.0))
    );
}

#[test]
fn root_failure_cannot_publish_a_partial_plan() {
    let mut measured = 0;
    let result = fill_continued(
        &[Kid {
            h: 10.0,
            ..Kid::default()
        }],
        &|_| page(100.0),
        Space::pages(1),
        &mut (),
        &mut |_, _, _, _, _| Err(Error::InvalidToken),
        &mut |_, _| {
            measured += 1;
            Measurement::default()
        },
    );
    assert!(matches!(result, Err(Error::InvalidToken)));
    assert_eq!(measured, 0);
}
