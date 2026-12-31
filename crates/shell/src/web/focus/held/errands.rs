//! What is asked about held keys, away from the window: whether the chat is
//! there, whether its page has them, and whether the Bridge has their text.

use super::owed::Page;
use super::{page, state};
use crate::host::webview_documents::CHAT_VIEW_ID;
use crate::host_link::ShellEvent;
use serde_json::json;
use std::sync::Mutex;
use std::thread::{self, Thread};
use std::time::{Duration, Instant};

/// A page that is there and does not say for so long that the chat is on it is
/// not going to: from then on it gets what is typed as it is.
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
pub(super) fn ask_page(view: &str, number: u64) {
    let js = format!("window.__kaminTakes&&__kaminTakes({number})");
    crate::web::execute_script(view, &js);
}

/// The page answers with `answered` when it has what it was given.
fn ask_receipt(view: &str, number: u64) {
    let js = format!("window.__kaminHas&&__kaminHas({number})");
    crate::web::execute_script(view, &js);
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
            let there = state().waiting(number).map(|held| held.there);
            let Some(mut there) = there else { return };
            // Its answer comes after every earlier choice has passed the
            // Bridge: none of them can take the page away again.
            if !there && command("claude-bridge.showsSession", &[&chat]) == Ok(json!(true)) {
                there = true;
                if let Some(held) = state().waiting(number) {
                    held.there = true;
                }
                if view == CHAT_VIEW_ID
                    && let Some(tx) = crate::host_link::event_tx()
                {
                    let _ = tx.try_send(ShellEvent::ChatBound(chat.clone()));
                }
            }
            if there {
                ask_page(&view, number);
            }
            if began.elapsed() > PATIENCE {
                let mut state = state();
                if state.waiting(number).is_none() {
                    return;
                }
                if page(&view).is_some() {
                    state.leave();
                } else {
                    // It still has to start. The text is safe meanwhile.
                    state.write_down();
                    began = Instant::now();
                }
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

/// Sees to it that every page says it has its keys, and that the text for the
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
        let given: Vec<(u64, String, Page)> = (state().owed.given.iter())
            .map(|it| (it.number, it.view.clone(), it.page))
            .collect();
        for (number, view, at) in given {
            if page(&view) == Some(at) {
                ask_receipt(&view, number);
            } else {
                state().owed.lost(number);
            }
        }
        while let Some(words) = { state().owed.to_store() } {
            let id = format!("typed:{}:{}", *RUN, words.number);
            let answer = command("claude-bridge.keepTyped", &[&words.chat, &id, &words.text]);
            let stored = answer == Ok(json!(true));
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
