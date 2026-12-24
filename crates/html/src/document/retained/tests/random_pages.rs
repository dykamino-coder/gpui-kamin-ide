//! Random pages: no panic, no endless layout, and an edited or resized
//! document paints the same quads as a document built anew.
//!
//! `KAMIN_FUZZ_SEEDS=from..to` runs other seeds than the short default.

#![allow(
    clippy::print_stdout,
    clippy::disallowed_methods,
    reason = "the report of a run asked for by hand; its seeds come from the environment"
)]

use super::{View, frame, open_sized};
use crate::Document;
use gpui::{Entity, TestAppContext, VisualTestContext};
use page::{Page, Rng};
use shrink::shrink;

mod contents_split;
mod data;
mod page;
mod resized_margin;
mod shrink;

fn quads(cx: &mut VisualTestContext) -> Vec<String> {
    cx.update(|window, _| {
        let quads = window.painted_quads().into_iter();
        quads
            // A clear colour keeps whatever hue it was computed with.
            .map(|q| match format!("{:?}", q.background) {
                clear if clear.ends_with("a: 0.0 })") => format!("{:?} clear", q.bounds),
                color => format!("{:?} {color}", q.bounds),
            })
            .collect()
    })
}

fn fresh(cx: &mut VisualTestContext, html: &str, width: f32) -> Option<Vec<String>> {
    let doc = Document::builder(html, "").build().ok()?;
    let (view, cx) = open_sized(cx, doc, (width, 300.));
    show(&view, cx, width);
    Some(quads(cx))
}

fn show(view: &Entity<View>, cx: &mut VisualTestContext, width: f32) {
    cx.update(|_, cx| view.update(cx, |v, _| v.viewport.0 = width));
    frame(cx);
    frame(cx);
}

/// A document shown at one width, then changed to another page or width.
#[derive(Clone)]
struct Change {
    before: (String, f32),
    after: (String, f32),
}

/// How a page failed: the kind (for shrinking), and what was seen.
type Failure = (&'static str, String);

fn differs(cx: &mut VisualTestContext, change: &Change) -> Option<Failure> {
    let (html, width) = &change.after;
    let kept = quads(cx);
    let whole = fresh(cx, html, *width)?;
    if kept == whole {
        return None;
    }
    let at = kept.iter().zip(&whole).take_while(|(a, b)| a == b).count();
    let seen = format!(
        "{} quads kept, {} anew, first other {at}:\n  kept {:?}\n  anew {:?}",
        kept.len(),
        whole.len(),
        kept.get(at),
        whole.get(at)
    );
    Some(("DIFF", seen))
}

/// Show `before`, make the change, compare with a document built anew. An
/// endless layout never returns: the process reports it and stops.
fn one(change: &Change) -> Option<Failure> {
    let page = format!("{:?} {:?}", change.before, change.after);
    let (done, finished) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        let waited = finished.recv_timeout(std::time::Duration::from_secs(15));
        if waited == Err(std::sync::mpsc::RecvTimeoutError::Timeout) {
            println!("HANG {page}");
            std::process::exit(3);
        }
    });
    let result = attempt(change);
    drop(done);
    result
}

/// The change comes to a page that has settled, and to one just opened.
fn attempt(change: &Change) -> Option<Failure> {
    attempt_when(change, true).or_else(|| attempt_when(change, false))
}

fn attempt_when(change: &Change, settled: bool) -> Option<Failure> {
    let run = || {
        let mut cx = TestAppContext::single();
        let doc = Document::builder(&change.before.0, "").build().ok()?;
        let (view, cx) = open_sized(&mut cx, doc, (change.before.1, 300.));
        if settled {
            show(&view, cx, change.before.1);
        }
        let html = &change.after.0;
        if change.before.0 != *html {
            let done = cx.update(|_, cx| view.update(cx, |v, _| v.doc.update(html, "").is_ok()));
            if !done {
                return None;
            }
        }
        show(&view, cx, change.after.1);
        differs(cx, change)
    };
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(run))
        .unwrap_or_else(|_| Some(("PANIC", String::new())))
}

fn check(seed: u64) -> Option<(Failure, Change)> {
    let mut rng = Rng(seed);
    let mut page = Page::new(&mut rng);
    let mut width = 400.;
    for _ in 0..4 {
        let before = (page.html(), width);
        if rng.below(3) == 0 {
            width = [400., 0., 37., 1200.][rng.below(4)];
        } else {
            page.edit(&mut rng);
        }
        let after = (page.html(), width);
        let change = Change { before, after };
        if let Some(failure) = one(&change) {
            return Some((failure, change));
        }
    }
    None
}

/// One change from a file: `width\nhtml\n@@@\nwidth\nhtml`.
#[test]
fn a_page_from_a_file() {
    let Ok(path) = std::env::var("KAMIN_FUZZ_PAGE") else {
        return;
    };
    let text = std::fs::read_to_string(path).unwrap();
    let side = |text: &str| {
        let (width, html) = text.split_once('\n').unwrap();
        (html.to_owned(), width.trim().parse().unwrap())
    };
    let (before, after) = text.split_once("\n@@@\n").unwrap();
    let change = Change {
        before: side(before),
        after: side(after),
    };
    let started = std::time::Instant::now();
    let seen = one(&change);
    println!("TOOK {} ms {seen:?}", started.elapsed().as_millis());
}

#[test]
fn random_pages_survive_edits_and_paint_as_if_built_anew() {
    let range = std::env::var("KAMIN_FUZZ_SEEDS").unwrap_or_else(|_| "40..90".into());
    let (from, to) = range.split_once("..").unwrap();
    let mut wrong = 0;
    for seed in from.parse::<u64>().unwrap()..to.parse::<u64>().unwrap() {
        println!("seed {seed}");
        let started = std::time::Instant::now();
        let found = check(seed);
        let took = started.elapsed().as_millis();
        if took > 5000 {
            println!("SLOW {seed} {took} ms");
        }
        let Some(((kind, _), change)) = found else {
            continue;
        };
        wrong += 1;
        println!("{kind} {seed}");
        let small = shrink(change, kind);
        println!("FOUND {kind} {seed}");
        println!("SMALL {seed} {} {:?}", small.before.1, small.before.0);
        println!("AFTER {seed} {} {:?}", small.after.1, small.after.0);
        println!(
            "SEEN {seed} {}",
            one(&small).map(|(_, seen)| seen).unwrap_or_default()
        );
    }
    assert_eq!(wrong, 0, "random pages failed");
}
