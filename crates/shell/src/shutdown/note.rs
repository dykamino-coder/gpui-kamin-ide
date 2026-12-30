//! What was not saved when the program ended. It stands in the file the next
//! launch waits for: written before the saving begins, so that an end nobody
//! could finish is told too, and emptied when all is saved.

use std::fs::File;
use std::io::{self, Read as _, Seek as _, Write as _};
use std::path::Path;
use std::sync::Mutex;

pub(super) const CHATS: &str = "chats";
pub(super) const LAYOUT: &str = "layout";

/// What the program before this one left, until it is told.
static LEFT: Mutex<Option<String>> = Mutex::new(None);

pub(super) fn write(mut file: &File, parts: &[&str]) -> io::Result<()> {
    file.set_len(0)?;
    file.rewind()?;
    file.write_all(parts.join(",").as_bytes())
}

/// Reads it once: a later start has nothing to say about this end.
fn take(path: &Path) -> io::Result<String> {
    let mut file = File::options().read(true).write(true).open(path)?;
    let mut parts = String::new();
    file.read_to_string(&mut parts)?;
    if !parts.is_empty() {
        file.set_len(0)?;
    }
    Ok(parts)
}

/// This program is the next one and nobody is closing any more.
pub(super) fn keep(path: &Path) {
    if let Ok(parts) = take(path)
        && let Some(text) = text(&parts)
    {
        crate::web::startup_log(format!("[launch] not saved before: {parts}"));
        *LEFT.lock().unwrap() = Some(text.into());
    }
}

fn text(parts: &str) -> Option<&'static str> {
    if parts.contains(CHATS) {
        Some(
            "KaminADE closed before everything was saved. Check the last messages and drafts in your chats.",
        )
    } else if parts.contains(LAYOUT) {
        Some(
            "KaminADE closed before the layout was saved. Panels and tabs may stand as they did before.",
        )
    } else {
        None
    }
}

pub(crate) fn tell_what_was_not_saved() {
    let Some(message) = LEFT.lock().unwrap().take() else {
        return;
    };
    if let Some(tx) = crate::host_link::event_tx() {
        let _ = tx.try_send(crate::host_link::ShellEvent::Toast(
            crate::ui::toasts::Toast {
                id: "not-saved-before".into(),
                severity: "warning".into(),
                message,
                sticky: true,
                ..Default::default()
            },
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_end_is_told_once_and_only_when_something_was_not_saved() {
        let dir = crate::test_temp::dir("not-saved");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("closing.lock");
        let file = File::create(&path).unwrap();
        write(&file, &[CHATS, LAYOUT]).unwrap();
        // The program died here.
        assert!(text(&take(&path).unwrap()).unwrap().contains("drafts"));
        assert_eq!(text(&take(&path).unwrap()), None, "told already");
        write(&file, &[CHATS, LAYOUT]).unwrap();
        write(&file, &[LAYOUT]).unwrap();
        assert!(text(&take(&path).unwrap()).unwrap().contains("Panels"));
        write(&file, &[CHATS]).unwrap();
        write(&file, &[]).unwrap();
        assert_eq!(take(&path).unwrap(), "", "all was saved");
    }
}
