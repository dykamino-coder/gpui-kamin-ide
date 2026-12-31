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
pub(crate) fn recipient(number: u64, chat: Option<&str>) -> Option<String> {
    let mut state = state();
    if state.waiting(number).is_some() {
        state.leave();
    }
    let i = state.pending.iter().position(|(n, _)| *n == number)?;
    let (_, text) = state.pending.remove(i);
    let Some(id) = chat.filter(|id| !id.is_empty()) else {
        return Some(text);
    };
    state.owed.write(id.to_owned(), text);
    drop(state);
    errands::settle();
    None
}
