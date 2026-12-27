//! Why a file could not be read, in the words of the interface.

use std::io::{Error, ErrorKind};

/// Windows words its errors in the system language. The log keeps that text,
/// the window speaks one language.
pub(crate) fn reason(err: &Error) -> String {
    const SHARING_VIOLATION: i32 = 32;
    const LOCK_VIOLATION: i32 = 33;
    match (err.kind(), err.raw_os_error()) {
        (ErrorKind::NotFound, _) => "The file was deleted or moved.".into(),
        (_, Some(SHARING_VIOLATION | LOCK_VIOLATION)) if cfg!(windows) => {
            "Another program is using the file.".into()
        }
        (ErrorKind::PermissionDenied, _) => "Access to the file is denied.".into(),
        (_, Some(code)) => format!("The file could not be read (system error {code})."),
        _ => format!("The file could not be read: {err}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reasons_do_not_repeat_the_system_text() {
        let missing = std::fs::read(crate::test_temp::dir("no-such-file")).unwrap_err();
        assert_eq!(reason(&missing), "The file was deleted or moved.");
        let denied = Error::from(ErrorKind::PermissionDenied);
        assert_eq!(reason(&denied), "Access to the file is denied.");
        #[cfg(windows)]
        assert_eq!(
            reason(&Error::from_raw_os_error(32)),
            "Another program is using the file."
        );
        assert_eq!(
            reason(&Error::from_raw_os_error(1117)),
            "The file could not be read (system error 1117)."
        );
    }
}
