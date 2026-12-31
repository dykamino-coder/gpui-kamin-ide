//! A close or creation can choose a chat whose id only the host knows.
//! Until it replies, text belongs to that action, even across another click.
use super::{TO_COME, errands, state};

pub(crate) fn await_recipient() -> u64 {
    let mut state = state();
    state.leave();
    let number = state.begin(TO_COME, "", true).expect("new action");
    drop(state);
    errands::settle();
    number
}

/// Only draft text survives a change of recipient. Never replay a submit.
pub(crate) fn recipient(number: u64, chat: Option<&str>) {
    let mut state = state();
    if state.waiting(number).is_some() {
        state.leave();
    }
    let Some(i) = state.pending.iter().position(|(n, _)| *n == number) else {
        return;
    };
    let (_, text) = state.pending.remove(i);
    let Some(id) = chat.filter(|id| !id.is_empty()) else {
        state.return_text(&text);
        return;
    };
    state.owed.write(id.to_owned(), text);
    drop(state);
    errands::settle();
}

/// Recheck on the UI thread after the independent layout and file saves.
pub(crate) fn unsaved() -> bool {
    super::leave();
    let state = state();
    state.saving() || !state.uncopied.is_empty()
}

pub(crate) fn take_uncopied() -> Option<String> {
    let mut state = state();
    (!state.uncopied.is_empty()).then(|| std::mem::take(&mut state.uncopied))
}

pub(crate) fn preview() -> Option<String> {
    let state = state();
    if state.uncopied.is_empty() {
        return None;
    }
    let mut chars = state.uncopied.chars();
    let mut text: String = chars
        .by_ref()
        .take(60)
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    if chars.next().is_some() {
        text.push_str("...");
    }
    Some(text)
}
