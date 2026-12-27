//! Stop only the child whose handle we retained when creating the PTY.

#[cfg(not(windows))]
pub(super) fn killer(
    child: &dyn portable_pty::Child,
) -> std::io::Result<Box<dyn portable_pty::ChildKiller + Send + Sync>> {
    Ok(child.clone_killer())
}

#[cfg(windows)]
pub(super) struct Killer(std::os::windows::io::OwnedHandle);

#[cfg(windows)]
pub(super) fn killer(child: &dyn portable_pty::Child) -> std::io::Result<Killer> {
    use std::os::windows::io::BorrowedHandle;
    let handle = child
        .as_raw_handle()
        .ok_or_else(|| std::io::Error::other("missing PTY process handle"))?;
    // The live child owns this handle for the duration of the duplication.
    let borrowed = unsafe { BorrowedHandle::borrow_raw(handle) };
    borrowed.try_clone_to_owned().map(Killer)
}

#[cfg(windows)]
impl Killer {
    pub(super) fn kill(&mut self) -> std::io::Result<()> {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
        use windows::Win32::System::Threading::{TerminateProcess, WaitForSingleObject};
        // portable-pty 0.9.0 inverts the result of TerminateProcess on a cloned killer.
        // The duplicated process handle cannot be redirected by PID reuse.
        let handle = HANDLE(self.0.as_raw_handle());
        unsafe {
            if WaitForSingleObject(handle, 0) == WAIT_OBJECT_0 {
                return Ok(());
            }
            // The exit code can become observable just before the handle is signalled.
            if let Err(error) = TerminateProcess(handle, 1)
                && WaitForSingleObject(handle, 1000) != WAIT_OBJECT_0
            {
                return Err(std::io::Error::other(error));
            }
        }
        Ok(())
    }
}

#[cfg(all(windows, test))]
mod tests {
    use super::*;
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};

    #[test]
    fn termination_with_only_wait_permission_is_a_real_failure() {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        use windows::Win32::System::Threading::CREATE_NO_WINDOW;

        let mut child = Command::new("cmd.exe")
            .args(["/d", "/q", "/k"])
            .creation_flags(CREATE_NO_WINDOW.0)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        // Keep the owning child handle open so the process ID cannot be reused.
        let wait = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, child.id()) }.unwrap();
        let mut limited = Killer(unsafe { OwnedHandle::from_raw_handle(wait.0) });
        let refused = limited.kill();
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(refused.is_err());
        limited.kill().unwrap();
    }
}
