//! The profile owner records uncertainty before it starts any writers.
//! Only the final drain can narrow or clear it. Closing the window needs no I/O.
use std::fs::File;
use std::io::{self, Read as _, Seek as _, Write as _};
use std::sync::Mutex;

pub(super) const CHATS: &str = "chats";
pub(super) const LAYOUT: &str = "layout";

static LEFT: Mutex<Option<String>> = Mutex::new(None);

pub(super) fn write(mut file: &File, parts: &[&str]) -> io::Result<()> {
    // Never truncate away the warning before writing its replacement.
    let next = parts.join(",");
    file.rewind()?;
    file.write_all(next.as_bytes())?;
    file.set_len(next.len() as u64)?;
    file.sync_all()
}

fn arm(mut file: &File) -> io::Result<Option<&'static str>> {
    file.rewind()?;
    let mut old = Vec::new();
    file.take(32).read_to_end(&mut old)?;
    write(file, &[CHATS, LAYOUT])?;
    Ok(match old.as_slice() {
        b"" => None,
        b"chats" => Some(
            "KaminADE could not confirm the last save. Check the last messages and drafts in your chats.",
        ),
        b"layout" => {
            Some("KaminADE could not confirm the last layout save. Check your panels and tabs.")
        }
        _ => Some(
            "KaminADE could not confirm the last save. Check your messages, drafts, panels and tabs.",
        ),
    })
}

pub(super) fn begin(file: &File) -> io::Result<()> {
    *LEFT.lock().unwrap() = arm(file)?.map(str::to_owned);
    Ok(())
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
        let file = tempfile::tempfile().unwrap();
        assert_eq!(arm(&file).unwrap(), None);
        // No exit callback after a crash.
        let both = arm(&file).unwrap().unwrap();
        assert!(both.contains("drafts") && both.contains("panels"));
        write(&file, &[LAYOUT]).unwrap();
        assert!(arm(&file).unwrap().unwrap().contains("panels"));
        write(&file, &[CHATS]).unwrap();
        assert!(arm(&file).unwrap().unwrap().contains("drafts"));
        write(&file, &[]).unwrap();
        assert_eq!(arm(&file).unwrap(), None);
    }
}
