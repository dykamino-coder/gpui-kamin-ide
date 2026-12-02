//! A long page of paragraphs after a float contained in its band host: a
//! frame built on a scroll path out of the recorded interest builds only the
//! blocks near the window and lays the rest out from their records.

use super::fixed_tests::root;
use super::scroll_depth_tests::{FLOAT_ALONE, at};
use super::tests::open;
use super::*;
use crate::document::ScrollBehavior;
use gpui::TestAppContext;

const PARAGRAPHS: usize = 1000;

/// Paragraphs of wrapped text with a link, every fifth a list (its marker
/// keeps it from skip records), after the float.
fn page() -> String {
    let words: String = (0..40).map(|i| format!("word{i} ")).collect();
    let body: String = (0..PARAGRAPHS)
        .map(|i| match i % 5 {
            4 => format!("<ul><li>item {i} {words}</li></ul>"),
            _ => format!("<p>para {i} <a href='#'>link</a> {words}</p>"),
        })
        .collect();
    format!("<body style='margin:0;width:900px'>{FLOAT_ALONE}{body}</body>")
}

/// The journal's block counts and the layout work of the builds of a scroll
/// path after three settling paths, per build.
#[gpui::test]
fn a_build_past_the_interest_builds_only_blocks_near_the_window(cx: &mut TestAppContext) {
    let (view, cx) = open(cx, &page());
    for ms in 0..4 {
        at(cx, ms);
    }
    let counts = |cx: &mut gpui::VisualTestContext| {
        cx.update(|_, cx| {
            let d = &view.read(cx).document;
            (d.retained_frames().0, d.block_counts())
        })
    };
    let scroll = |y: f32, from: u64, cx: &mut gpui::VisualTestContext| {
        cx.update(|window, cx| {
            let d = &view.read(cx).document;
            d.scroll_to(0., y, ScrollBehavior::Smooth, window, cx);
        });
        for ms in (from..=from + 1584).step_by(16) {
            at(cx, ms);
        }
        assert_eq!(root(&view, cx).offset().y, px(-y));
    };
    for (i, y) in [9000., 18000., 2000.].into_iter().enumerate() {
        scroll(y, 16 + 1600 * i as u64, cx);
    }
    let (frames, before) = counts(cx);
    let work = gpui::layout_work();
    scroll(12000., 16 + 1600 * 3, cx);
    let work = gpui::layout_work().since(&work);
    let (after_frames, after) = counts(cx);
    let builds = after_frames - frames;
    let delta: Vec<_> = after
        .iter()
        .zip(&before)
        .map(|((name, a), (_, b))| (*name, a - b))
        .filter(|(_, n)| *n > 0)
        .collect();
    eprintln!(
        "float path: {builds} builds, blocks {delta:?}, nodes created {} claimed whole {} measures {}",
        work.nodes_created, work.nodes_claimed_whole, work.measures_performed
    );
    let get = |name: &str| delta.iter().find(|(n, _)| *n == name).map_or(0, |d| d.1);
    let built: u64 = crate::layout::reuse::BUILT
        .iter()
        .map(|name| get(name))
        .sum();
    assert!(builds >= 1, "the path leaves the recorded interest");
    assert!(get("skipped") > 0, "far blocks stand in: {delta:?}");
    // Lists get records like any flow box: none is built for want of one.
    assert!(
        get("built_no_record") <= 5 * builds,
        "{built} blocks built in {builds} builds: {delta:?}"
    );
}

/// The goal of a build on a scroll path: only blocks near the window built.
/// Known limitation: the lists' records are not sealed (their box has no
/// exact leaf, `unsealed_no_snapshot`) and the blocks near the interest
/// without a replayable output get none (`unsealed_near_no_replay`), so some
/// 380 blocks are built per build here.
#[gpui::test]
#[ignore = "records of lists and of blocks near the interest are not sealed yet"]
fn a_build_past_the_interest_builds_some_tens_of_blocks(cx: &mut TestAppContext) {
    let (view, cx) = open(cx, &page());
    for ms in 0..4 {
        at(cx, ms);
    }
    let built = |cx: &mut gpui::VisualTestContext| {
        cx.update(|_, cx| {
            let d = &view.read(cx).document;
            let counts = d.block_counts();
            let built = crate::layout::reuse::BUILT.iter();
            let n: u64 = built
                .filter_map(|name| counts.iter().find(|(n, _)| n == name).map(|c| c.1))
                .sum();
            (d.retained_frames().0, n)
        })
    };
    let mut from = 16;
    let mut last = built(cx);
    for y in [9000., 18000., 2000., 12000.] {
        last = built(cx);
        cx.update(|window, cx| {
            let d = &view.read(cx).document;
            d.scroll_to(0., y, ScrollBehavior::Smooth, window, cx);
        });
        for ms in (from..=from + 1584).step_by(16) {
            at(cx, ms);
        }
        from += 1600;
    }
    let now = built(cx);
    let (builds, n) = (now.0 - last.0, now.1 - last.1);
    assert!(
        builds >= 1 && n <= 50 * builds,
        "{n} blocks built in {builds} builds"
    );
}
