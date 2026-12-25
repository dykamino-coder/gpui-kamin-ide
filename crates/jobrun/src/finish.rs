//! What the runner reports once the command has finished by itself.

use std::fmt::Display;
use std::io::Write;

/// The command's own exit code. When the processes it left running could not
/// be released from the job, they end with the runner; the caller is told so
/// on stderr instead of seeing a plain success.
pub fn exit_code<E: Display>(code: i32, release: Result<(), E>, stderr: &mut impl Write) -> i32 {
    if let Err(err) = release {
        let _ = writeln!(
            stderr,
            "kamin-jobrun: processes the command left running will be ended with the runner: \
             cannot release them from the job: {err}"
        );
    }
    code
}

#[cfg(test)]
mod tests {
    use super::exit_code;

    #[test]
    fn a_refused_release_is_reported_with_the_command_code() {
        let mut stderr = Vec::new();
        let code = exit_code(0, Err("access denied"), &mut stderr);
        assert_eq!(code, 0);
        let text = String::from_utf8(stderr).unwrap();
        assert!(text.contains("access denied"), "{text}");
        assert!(text.contains("left running"), "{text}");
    }

    #[test]
    fn a_released_job_reports_nothing() {
        let mut stderr = Vec::new();
        assert_eq!(exit_code(3, Ok::<(), &str>(()), &mut stderr), 3);
        assert!(stderr.is_empty());
    }
}
