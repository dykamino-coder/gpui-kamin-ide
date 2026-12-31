//! The launch ticket covers the gap before the listener starts, also for
//! 1.1.12. The open writer handle lives until process death. A lost discovery
//! record or a timeout can delay a start, never authorize a second writer.
use super::note;
use crate::startup::waiting;
use std::fs::File;
use std::io;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

static OWNER: OnceLock<File> = OnceLock::new();
static STARTING: Mutex<Option<File>> = Mutex::new(None);

pub(crate) fn listening() {
    STARTING.lock().unwrap().take();
}

pub(crate) fn owner() -> Option<&'static File> {
    OWNER.get()
}

pub(crate) fn closing() {
    // No disk operation before the UI removes the window.
    crate::web::exit::limit::limit_exit();
    crate::win_integration::instance::withdraw();
}

pub(super) fn ended(missing: &[&str]) {
    if let Some(file) = owner()
        && let Err(e) = note::write(file, missing)
    {
        eprintln!("[exit] cannot update the save warning: {e}");
    }
    // Even a successful drain cannot release ownership. A timed-out writer
    // may still publish its temporary file while CEF shuts down.
}

fn ticket(dir: &Path) -> io::Result<File> {
    std::fs::create_dir_all(dir)?;
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("starting.lock"))?;
    file.try_lock()?;
    Ok(file)
}

fn writer(path: &Path) -> io::Result<File> {
    let mut options = File::options();
    options.create(true).truncate(false).read(true).write(true);
    // Share reads for the old launch check. Deny other writers and deletion,
    // including the read/write handle 1.1.12 keeps even before it locks.
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt as _;
        options.share_mode(1); // FILE_SHARE_READ
    }
    let file = options.open(path)?;
    #[cfg(not(windows))]
    file.try_lock()?;
    Ok(file)
}

enum Launch {
    Wait,
    Forwarded,
    Start { ticket: File, owner: File },
}

#[cfg(windows)]
use crate::win_integration::legacy;

fn attempt(dir: &Path, port: u16, probe: &mut impl FnMut() -> bool) -> io::Result<Launch> {
    #[cfg(windows)]
    let old = || legacy::waiting(port);
    #[cfg(not(windows))]
    let old = || {
        let _ = port;
        Ok(false)
    };
    acquire(dir, old, probe)
}

fn acquire(
    dir: &Path,
    old: impl Fn() -> io::Result<bool>,
    probe: &mut impl FnMut() -> bool,
) -> io::Result<Launch> {
    // Leave even the guard files alone while an old program may be using them.
    if old()? {
        return Ok(Launch::Wait);
    }
    let ticket = ticket(dir)?;
    // 1.1.12 also holds this ticket through binding its port.
    if old()? {
        return Ok(Launch::Wait);
    }
    let path = dir.join("closing.lock");
    let owner = match writer(&path) {
        Ok(owner) => owner,
        Err(_) if probe() => return Ok(Launch::Forwarded),
        Err(error) => return Err(error),
    };
    // From here on the cross must never kill a writer, even halfway
    // through arming the warning before the host starts.
    waiting::show(waiting::Stage::Starting);
    note::begin(&owner)?;
    Ok(Launch::Start { ticket, owner })
}

pub(crate) fn forward(port: u16, mut probe: impl FnMut() -> bool) -> bool {
    crate::web::wait_for_predecessor();
    let dir = crate::host_link::data_dirs().1;
    let mut reported = false;
    loop {
        match attempt(&dir, port, &mut probe) {
            Ok(Launch::Start { ticket, owner }) => {
                OWNER.set(owner).expect("one launch per process");
                #[cfg(windows)]
                if let Err(error) = legacy::announce() {
                    eprintln!("[launch] cannot announce the profile guard: {error}");
                }
                *STARTING.lock().unwrap() = Some(ticket);
                waiting::settled();
                return false;
            }
            Ok(Launch::Forwarded) => {
                waiting::over();
                return true;
            }
            Err(error) => {
                waiting::show(waiting::Stage::Waiting);
                if !reported {
                    reported = true;
                    waiting::again();
                    eprintln!("[launch] waiting for the profile: {error}");
                }
            }
            Ok(Launch::Wait) => waiting::show(waiting::Stage::Legacy),
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

#[cfg(test)]
mod launch_tests;
