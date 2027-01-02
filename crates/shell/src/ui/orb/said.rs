//! Which chats of Zen wait without a word: of many cards that wait at once only
//! the chosen one says so. The program and the page of the card go by this.

use std::collections::HashSet;
use std::sync::{LazyLock, Mutex, PoisonError};

static SILENT: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// `Orb.module.css` has the line visible without this.
const NAME: &str = "--kamin-wait-said";

fn all() -> std::sync::MutexGuard<'static, HashSet<String>> {
    SILENT.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(super) fn is_silent(view: &str) -> bool {
    all().contains(view)
}

pub(crate) fn silent(view: &str, on: bool) {
    if is_silent(view) == on {
        return;
    }
    if on {
        all().insert(view.to_string());
    } else {
        all().remove(view);
    }
    tell(view, on);
}

fn tell(view: &str, on: bool) {
    let set = if on {
        format!("setProperty('{NAME}','hidden')")
    } else {
        format!("removeProperty('{NAME}')")
    };
    crate::web::execute_script(view, &format!("document.documentElement.style.{set}"));
}

/// For the page that has just come up: a choice may have been lost on its way.
pub(crate) fn repeat(view: &str) {
    tell(view, is_silent(view));
}

/// What a document of `view` starts with. Not a rule of a style: what is said
/// later has to take its place.
pub(crate) fn block(view: &str) -> String {
    if !is_silent(view) {
        return String::new();
    }
    format!("<script>document.documentElement.style.setProperty('{NAME}','hidden')</script>")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_of_a_card_that_is_not_chosen_begins_silent() {
        let (chosen, other) = ("said-test.chosen", "said-test.other");
        silent(other, true);
        assert_eq!(block(chosen), "");
        assert!(block(other).contains("'--kamin-wait-said','hidden'"));
        silent(other, false);
        assert_eq!(block(other), "");
    }
}
