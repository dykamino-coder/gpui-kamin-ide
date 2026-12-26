//! Hands a path or an address to Windows: Explorer for "show it in its folder",
//! the associated program for the rest.

use serde_json::Value;
use smol::channel::Sender;

use crate::events::ShellEvent;

/// Shows `path` in Explorer: a folder is opened, a file is selected in its
/// folder. The error is a sentence for the person who clicked.
///
/// Explorer itself never reports a wrong path, it silently shows Documents, so
/// the path is checked here. A dead network drive makes the check slow: callers
/// on a thread that must not wait use [`reveal_from`] or a thread of their own.
pub(crate) fn reveal(path: &str) -> Result<(), String> {
    let path = path.replace('/', "\\");
    let is_dir = std::fs::metadata(&path)
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => format!("There is no such file or folder: {path}"),
            _ => format!("{path} could not be opened: {e}"),
        })?
        .is_dir();
    let mut explorer = std::process::Command::new("explorer.exe");
    if is_dir {
        explorer.arg(&path);
    } else {
        // Explorer wants the quotes around the path, not around the whole
        // argument: otherwise it misses a file with a comma or a space.
        #[cfg(windows)]
        std::os::windows::process::CommandExt::raw_arg(
            &mut explorer,
            format!("/select,\"{path}\""),
        );
    }
    explorer
        .spawn()
        .map(drop)
        .map_err(|e| format!("Explorer did not start: {e}"))
}

/// [`reveal`] for a click in the window: off its thread, a refusal is a toast.
pub(crate) fn reveal_from(path: String, tx: &Sender<ShellEvent>) {
    let tx = tx.clone();
    std::thread::spawn(move || {
        if let Err(reason) = reveal(&path) {
            crate::host::rpc::toast(&tx, "error", reason);
        }
    });
}

/// The answer to `shell.revealPath`: null when shown, else the reason.
pub(crate) fn reveal_answer(path: Option<&str>) -> Value {
    match path.filter(|p| !p.is_empty()).map(reveal) {
        Some(Ok(())) => Value::Null,
        Some(Err(reason)) => Value::String(reason),
        None => Value::String("No path was given".into()),
    }
}

/// The answer to `shell.openExternal`: whether a program took the target.
pub(crate) fn external_answer(target: Option<&str>) -> Value {
    Value::Bool(target.is_some_and(|t| !t.is_empty() && open::that_detached(t).is_ok()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Explorer would show Documents for these and the person would not know why.
    #[test]
    fn a_path_that_is_not_there_is_refused_with_its_name() {
        let gone = std::env::temp_dir().join("kamin-no-such-folder-9f2c/inner");
        let answer = reveal_answer(gone.to_str());
        let reason = answer.as_str().expect("a reason");
        assert!(
            reason.contains("kamin-no-such-folder-9f2c\\inner"),
            "{reason}"
        );
        assert_eq!(reveal_answer(None), reveal_answer(Some("")));
        assert!(reveal_answer(None).is_string());
    }
}
