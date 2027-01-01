//! Pages that missed something while nobody saw them. The window still has the
//! picture from before and would show it until the page has drawn the new one.
//! The extension says that a page is behind (`webview.outdated`), and the page
//! itself that it is not any more, after the frame with what it missed
//! (`__kaminCurrent` in `webview_transport.js`).

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

/// The number of the last miss of each page that is behind.
static MISSED: LazyLock<Mutex<HashMap<String, u64>>> = LazyLock::new(Default::default);

pub(crate) fn missed(view: &str, mark: u64) {
    MISSED.lock().unwrap().insert(view.to_owned(), mark);
}

/// The page has drawn everything up to `mark`. Whether it was behind until now.
pub(crate) fn current(view: &str, mark: u64) -> bool {
    let mut missed = MISSED.lock().unwrap();
    let ends = missed.get(view).is_some_and(|last| *last <= mark);
    ends && missed.remove(view).is_some()
}

/// The window has an old picture of this page. One that is starting has none.
pub(crate) fn shows_old(view: &str) -> bool {
    MISSED.lock().unwrap().contains_key(view)
}

pub(super) fn forget(view: &str) {
    MISSED.lock().unwrap().remove(view);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_word_of_an_earlier_miss_does_not_end_a_later_one() {
        let view = "outdated-test";
        assert!(!shows_old(view) && !current(view, 1));
        missed(view, 1);
        missed(view, 2);
        assert!(!current(view, 1) && shows_old(view));
        assert!(current(view, 2) && !shows_old(view));
        missed(view, 3);
        forget(view);
        assert!(!shows_old(view));
    }
}
