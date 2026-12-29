//! The part of a panel's head that belongs to the page under it. Such a page
//! fills the whole panel; the program lays its tabs and buttons over the top of
//! it and tells the page what they leave free.

use gpui::{Bounds, Pixels};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

/// What the program takes from the left and from the right.
type Taken = [i32; 2];

static PLACES: LazyLock<Mutex<HashMap<String, Taken>>> = LazyLock::new(Mutex::default);

/// `free`: the part of the head for the page `view`, which stands in `panel`.
pub(crate) fn place(view: &str, panel: Bounds<Pixels>, free: Bounds<Pixels>) {
    let side = |from: Pixels, to: Pixels| f32::from(to - from).round().max(0.0) as i32;
    let taken = [
        side(panel.left(), free.left()),
        side(free.right(), panel.right()),
    ];
    let before = PLACES.lock().unwrap().insert(view.to_string(), taken);
    if before != Some(taken) {
        tell(view, taken);
    }
}

/// The same to a new document: its style may be older than the last change.
pub(crate) fn repeat(view: &str) {
    let taken = PLACES.lock().unwrap().get(view).copied();
    if let Some(taken) = taken {
        tell(view, taken);
    }
}

/// The style a document of `view` starts with.
pub(super) fn block(view: &str) -> String {
    let taken = PLACES.lock().unwrap().get(view).copied();
    let rules = |taken| {
        let of = |(name, size)| format!("{name}:{size}px;");
        sizes(taken).map(of).concat()
    };
    taken.map_or_else(String::new, |taken| {
        format!("<style>:root{{{}}}</style>", rules(taken))
    })
}

fn sizes([left, right]: Taken) -> [(&'static str, i32); 3] {
    [
        ("--kamin-head", kamin_metrics::PANEL_HEAD as i32),
        ("--kamin-head-left", left),
        ("--kamin-head-right", right),
    ]
}

fn tell(view: &str, taken: Taken) {
    let set = |(name, size)| format!("s.setProperty('{name}','{size}px');");
    let set = sizes(taken).map(set).concat();
    super::execute_script(
        view,
        &format!("{{const s=document.documentElement.style;{set}}}"),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, px, size};

    #[test]
    fn a_new_document_starts_with_the_place_it_has() {
        let area = |x: f32, w: f32| Bounds::new(point(px(x), px(80.)), size(px(w), px(56.)));
        assert_eq!(block("head-test"), "");
        place("head-test", area(300., 700.), area(430.4, 520.));
        assert_eq!(
            block("head-test"),
            "<style>:root{--kamin-head:56px;--kamin-head-left:130px;--kamin-head-right:50px;}</style>"
        );
    }
}
