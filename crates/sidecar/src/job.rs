//! Job Object: ребёнок умирает вместе с шеллом (KILL_ON_JOB_CLOSE) —
//! никаких осиротевших node-хостов. The host starts suspended and runs only
//! once it is in the job, so nothing it starts can escape the job.

#[cfg(windows)]
mod imp {
    use std::os::windows::io::AsRawHandle as _;
    use std::sync::Mutex;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
    };
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject,
    };
    use windows::Win32::System::Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME};

    /// The shell's job, once created and configured; a failed attempt is not
    /// kept, so the next start tries again.
    static JOB: Mutex<Option<isize>> = Mutex::new(None);

    fn job() -> Result<HANDLE, String> {
        let mut slot = JOB
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(raw) = *slot {
            return Ok(HANDLE(raw as *mut _));
        }
        // SAFETY: plain Win32 calls on a handle created here; `info` is a
        // live, fully initialised structure of the class named in the call.
        unsafe {
            let job = CreateJobObjectW(None, None).map_err(|e| format!("CreateJobObject: {e}"))?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let size = u32::try_from(std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>())
                .unwrap_or(0);
            if let Err(err) = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&info).cast(),
                size,
            ) {
                let _ = CloseHandle(job);
                return Err(format!("SetInformationJobObject: {err}"));
            }
            *slot = Some(job.0 as isize);
            Ok(job)
        }
    }

    /// Ends every process of the job.
    pub fn end() {
        let slot = JOB
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(raw) = *slot {
            // SAFETY: the job is never closed once kept.
            let _ = unsafe { TerminateJobObject(HANDLE(raw as *mut _), 1) };
        }
    }

    /// Job teardown and process handle cleanup can overlap. Keep the
    /// deny-write share alive even if the shell dies before the host.
    pub fn hold_profile(child: &std::process::Child, file: &std::fs::File) -> Result<(), String> {
        use windows::Win32::Foundation::{DUPLICATE_SAME_ACCESS, DuplicateHandle};
        use windows::Win32::System::Threading::GetCurrentProcess;
        let mut remote = HANDLE::default();
        // SAFETY: both borrowed handles are live. The duplicate belongs to
        // the suspended child, is not inheritable and closes at its exit.
        unsafe {
            DuplicateHandle(
                GetCurrentProcess(),
                HANDLE(file.as_raw_handle()),
                HANDLE(child.as_raw_handle()),
                &mut remote,
                0,
                false,
                DUPLICATE_SAME_ACCESS,
            )
        }
        .map_err(|e| format!("cannot hold the host profile: {e}"))
    }

    pub fn attach(child: &std::process::Child) -> Result<(), String> {
        let job = job()?;
        // SAFETY: both handles are live: the job is never closed once kept,
        // and the child's handle lives as long as `child`.
        unsafe { AssignProcessToJobObject(job, HANDLE(child.as_raw_handle())) }
            .map_err(|e| format!("AssignProcessToJobObject: {e}"))
    }

    /// Resume the threads of a process started with CREATE_SUSPENDED.
    pub fn resume(pid: u32) -> Result<(), String> {
        let mut resumed = 0;
        // SAFETY: the snapshot and thread handles are created and closed
        // here; `entry` is initialised with its size as the API requires.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)
                .map_err(|e| format!("CreateToolhelp32Snapshot: {e}"))?;
            let mut entry = THREADENTRY32 {
                dwSize: u32::try_from(std::mem::size_of::<THREADENTRY32>()).unwrap_or(0),
                ..Default::default()
            };
            let mut more = Thread32First(snapshot, &mut entry).is_ok();
            while more {
                if entry.th32OwnerProcessID == pid
                    && let Ok(thread) = OpenThread(THREAD_SUSPEND_RESUME, false, entry.th32ThreadID)
                {
                    if ResumeThread(thread) != u32::MAX {
                        resumed += 1;
                    }
                    let _ = CloseHandle(thread);
                }
                more = Thread32Next(snapshot, &mut entry).is_ok();
            }
            let _ = CloseHandle(snapshot);
        }
        if resumed == 0 {
            return Err(format!("no thread of process {pid} could be resumed"));
        }
        Ok(())
    }
}

#[cfg(windows)]
pub use imp::{attach, end, hold_profile, resume};

#[cfg(not(windows))]
pub fn end() {}

#[cfg(not(windows))]
pub fn attach(_child: &std::process::Child) -> Result<(), String> {
    Ok(())
}
