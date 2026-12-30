//! One lock for all browsers: the window thread takes it for every frame, the
//! browser's own threads for every page frame and request. When it is taken,
//! the window's wait is named by the place that has it (`[held]`).
use super::{Browser, Runtime};
use std::panic::Location;
use std::sync::{LockResult, Mutex, MutexGuard, PoisonError, TryLockError};

#[derive(Default)]
pub(super) struct Registry {
    runtime: Mutex<Runtime<Browser>>,
    /// Who took it last.
    holder: Mutex<Option<&'static Location<'static>>>,
}

impl Registry {
    #[track_caller]
    pub(super) fn lock(&self) -> LockResult<MutexGuard<'_, Runtime<Browser>>> {
        let here = Location::caller();
        let holder = || self.holder.lock().unwrap_or_else(PoisonError::into_inner);
        let runtime = match self.runtime.try_lock() {
            Ok(runtime) => Ok(runtime),
            Err(TryLockError::Poisoned(error)) => Err(error),
            Err(TryLockError::WouldBlock) => {
                let who = *holder();
                let _wait = gpui::foreground_hold::hold("wait/browsers", 0, who);
                self.runtime.lock()
            }
        };
        *holder() = Some(here);
        runtime
    }
}

#[track_caller]
pub(in crate::web) fn publish<T>(id: &str, token: u64, f: impl FnOnce() -> T) -> Option<T> {
    let r = super::RUNTIME.lock().ok()?;
    r.current(id, token).then(f)
}

/// Serve a page: the document it gets is the one its last state is asked of,
/// also after the shell counts another one.
#[track_caller]
pub(in crate::web) fn serve<T>(
    id: &str,
    owner: &str,
    token: u64,
    f: impl FnOnce() -> T,
) -> Option<T> {
    let mut r = super::RUNTIME.lock().ok()?;
    let e = r.entries.get(id)?;
    if e.owner != owner || crate::host::webview_owner::key(id) != owner || !r.current(id, token) {
        return None;
    }
    let document = || crate::host::webview_state::document(owner);
    let before = document();
    let page = f();
    // Reading the page by a request of its own begins no document.
    if document() != before {
        r.entries.get_mut(id)?.document = document();
    }
    Some(page)
}

/// Capture and use a document address without crossing a renderer replacement.
#[track_caller]
pub(in crate::web) fn with_owner<T>(id: &str, owner: &str, f: impl FnOnce(u64) -> T) -> Option<T> {
    let r = super::RUNTIME.lock().ok()?;
    let e = r.entries.get(id)?;
    (e.owner == owner
        && crate::host::webview_owner::key(id) == owner
        && r.current(id, e.incarnation))
    .then(|| f(e.incarnation))
}

#[cfg(test)]
mod tests {
    use super::Registry;
    use gpui::foreground_hold::{Held, watch};
    use std::cell::RefCell;
    use std::sync::mpsc;
    use std::time::Duration;

    thread_local! {
        static SEEN: RefCell<Vec<Held>> = const { RefCell::new(Vec::new()) };
    }

    #[test]
    fn a_wait_of_the_window_names_the_place_that_has_the_lock() {
        let registry = Registry::default();
        let (taken, wait) = mpsc::channel();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let (_has, line) = (registry.lock().unwrap(), line!());
                taken.send(line).unwrap();
                std::thread::sleep(Duration::from_millis(200));
            });
            let line = wait.recv().unwrap();
            watch(Duration::from_millis(50), |held| {
                SEEN.with_borrow_mut(|seen| seen.push(held));
            });
            drop(registry.lock());
            drop(registry.lock());
            let seen = SEEN.take();
            assert_eq!(seen.len(), 1);
            assert_eq!(seen[0].what, "wait/browsers");
            assert_eq!(seen[0].location.unwrap().line(), line);
        });
    }
}
