//! What is asked about held keys, away from the window: whether the chat is
//! there, whether its page has their text, and whether the Bridge has it.

use super::owed::Given;
use super::{page, state};
use serde_json::json;
use std::sync::Mutex;
use std::thread::{self, Thread};
use std::time::{Duration, Instant};

/// Persist the draft periodically. Time alone never grants input to a page.
const PATIENCE: Duration = Duration::from_secs(180);
const SOON: Duration = Duration::from_millis(100);

fn command(name: &str, args: &[&str]) -> Result<serde_json::Value, String> {
    let mut all = vec![json!(name)];
    all.extend(args.iter().map(|arg| json!(arg)));
    match crate::host_link::client() {
        Some(client) => client.request("kamin:command:execute", all),
        None => Err("no host".into()),
    }
}

/// The page answers with `answered` when its caret stands in a line, or cannot.
pub(super) fn ask_page(view: &str, number: u64, tab: Option<&str>) {
    let js = format!("window.__kaminTakes&&__kaminTakes({number},{})", json!(tab));
    crate::web::execute_script(view, &js);
}

/// The page answers with `took`. It takes a number once, however often it is told.
fn give(part: &Given) {
    let (chat, text) = (json!(part.chat), json!(part.said()));
    let js = format!(
        "window.__kaminPut&&__kaminPut({},{chat},{text})",
        part.number
    );
    crate::web::execute_script(&part.view, &js);
}

/// Ask until the page has the chat of this choice and takes what was typed.
pub(super) fn wait_for(number: u64, view: &str, chat: &str) {
    if cfg!(test) {
        return;
    }
    let (view, chat) = (view.to_owned(), chat.to_owned());
    thread::spawn(move || {
        let (mut began, mut pause) = (Instant::now(), SOON);
        loop {
            let Some(there) = state().waiting(number).map(|held| held.there) else {
                return;
            };
            if !there && let Ok(value) = command("claude-bridge.showsSession", &[&chat, "tab"]) {
                let mut state = state();
                let Some(held) = state.waiting(number) else {
                    return;
                };
                if let Some(tab) = value.as_str() {
                    held.tab = Some(tab.to_owned());
                    held.there = true;
                } else if value == true {
                    // An older extension can confirm the display only. Return text as a draft.
                    state.leave();
                    drop(state);
                    settle();
                    return;
                }
            }
            let target = state()
                .waiting(number)
                .filter(|held| held.there)
                .map(|held| held.tab.clone());
            if let Some(tab) = target {
                ask_page(&view, number, tab.as_deref());
            }
            if began.elapsed() > PATIENCE {
                let mut state = state();
                if state.waiting(number).is_none() {
                    return;
                }
                state.write_down();
                began = Instant::now();
                drop(state);
                settle();
            }
            thread::sleep(pause);
            pause = (pause * 2).min(Duration::from_secs(1));
        }
    });
}

/// The one that settles, while there is something to settle.
static AT_WORK: Mutex<Option<Thread>> = Mutex::new(None);

/// Sees to it that every page says it has its text, and that the text for the
/// chats that were left is in their drafts.
pub(super) fn settle() {
    if cfg!(test) {
        return;
    }
    let mut at_work = AT_WORK.lock().unwrap();
    if let Some(thread) = at_work.as_ref() {
        thread.unpark();
        return;
    }
    if !state().owed.settled() {
        *at_work = Some(thread::spawn(work).thread().clone());
    }
}

fn work() {
    let mut pause = SOON;
    loop {
        {
            let mut at_work = AT_WORK.lock().unwrap();
            if state().owed.settled() {
                *at_work = None;
                return;
            }
        }
        let given = state().owed.given.clone();
        for part in &given {
            if page(&part.view) == Some(part.page) {
                give(part);
            } else {
                state().lost(part.number);
            }
        }
        state().owed.release(Instant::now());
        while let Some(words) = { state().owed.to_store() } {
            let id = format!("typed:{}:{}", *RUN, words.number);
            let answer = command(
                "claude-bridge.keepTyped",
                &[&words.chat, &id, &words.text, "recipient"],
            );
            let returned = answer == Ok(json!("missing"));
            if returned {
                // Keep it before retiring the write. Quit may run before the UI event.
                state().return_text(&words.text);
                if let Some(tx) = crate::host_link::event_tx() {
                    let _ = tx.try_send(crate::events::ShellEvent::SessionTextLeft);
                }
            }
            let stored = returned || answer == Ok(json!(true));
            // Without an answer the Bridge may have it. It takes a number once.
            state().owed.stored(words.number, stored, answer.is_err());
            if !stored {
                break;
            }
            pause = SOON;
        }
        let since = Instant::now();
        thread::park_timeout(pause);
        let woken = since.elapsed() < pause;
        pause = if woken {
            SOON
        } else {
            (pause * 2).min(Duration::from_secs(5))
        };
    }
}

/// The numbers begin anew with the program.
static RUN: std::sync::LazyLock<u128> = std::sync::LazyLock::new(|| {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    now.map_or(0, |since| since.as_millis())
});
