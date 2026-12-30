//! The order of the chats: the person's own, new ones at the end.

/// `open` in the order of `kept`; what `kept` does not name follows as it came.
pub(super) fn ordered(open: Vec<String>, kept: &[String]) -> Vec<String> {
    let place = |id: &String| kept.iter().position(|k| k == id).unwrap_or(kept.len());
    let mut chats = open;
    chats.sort_by_key(place);
    chats
}

/// `from` with the chat `id` and the one at `at` in each other's place.
pub(super) fn swapped(from: &[String], id: &str, at: usize) -> Vec<String> {
    let mut chats = from.to_vec();
    if let Some(own) = chats.iter().position(|chat| chat == id)
        && at < chats.len()
    {
        chats.swap(own, at);
    }
    chats
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(names: &str) -> Vec<String> {
        names.split(' ').map(String::from).collect()
    }

    #[test]
    fn a_new_chat_comes_last_and_a_closed_one_leaves_no_gap() {
        assert_eq!(ordered(ids("a b c d"), &ids("c gone a")), ids("c a b d"));
        assert_eq!(ordered(ids("a b"), &[]), ids("a b"));
    }

    #[test]
    fn a_dropped_chat_changes_places_with_the_one_under_it() {
        assert_eq!(swapped(&ids("a b c"), "a", 2), ids("c b a"));
        assert_eq!(swapped(&ids("a b c"), "gone", 1), ids("a b c"));
        assert_eq!(swapped(&ids("a b c"), "b", 7), ids("a b c"));
    }
}
