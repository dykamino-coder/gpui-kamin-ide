//! Реестр доступности, а не владелец: запись удаляется синхронно с последним
//! элементом GPUI, держащим Lease. Единственный отдельный владелец — PIN,
//! пока строка держит фокус окна, даже вне виртуального списка.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex, Weak};

use gpui::{App, FocusHandle, Window};

struct Entry {
    owner: Weak<Lease>,
    handle: FocusHandle,
}

static HANDLES: LazyLock<Mutex<BTreeMap<String, Entry>>> =
    LazyLock::new(|| Mutex::new(BTreeMap::new()));
static PIN: Mutex<Option<(String, FocusHandle)>> = Mutex::new(None);
static VISITED: AtomicUsize = AtomicUsize::new(0);

/// GPUI хранит lease в состоянии элемента, включая переигрываемые вью.
pub(super) struct Lease(String);

impl Drop for Lease {
    fn drop(&mut self) {
        let mut handles = HANDLES.lock().unwrap();
        if handles
            .get(&self.0)
            .is_some_and(|entry| std::ptr::eq(entry.owner.as_ptr(), self))
        {
            handles.remove(&self.0);
        }
    }
}

fn pinned(id: &str) -> Option<FocusHandle> {
    PIN.lock()
        .unwrap()
        .as_ref()
        .filter(|(pin, _)| pin == id)
        .map(|(_, handle)| handle.clone())
}

/// Вызывается до layout; lease затем передаётся в element state GPUI.
pub(super) fn own(id: &str, cx: &mut App) -> Arc<Lease> {
    #[cfg(test)]
    super::test_scope::assert_isolated();
    let existing = HANDLES
        .lock()
        .unwrap()
        .get(id)
        .and_then(|e| e.owner.upgrade());
    if let Some(existing) = existing {
        return existing;
    }
    let owner = Arc::new(Lease(id.to_string()));
    let handle = pinned(id).unwrap_or_else(|| mint(cx));
    HANDLES.lock().unwrap().insert(
        id.to_string(),
        Entry {
            owner: Arc::downgrade(&owner),
            handle,
        },
    );
    owner
}

pub(super) fn lookup(id: &str) -> Option<FocusHandle> {
    let handle = HANDLES.lock().unwrap().get(id).map(|e| e.handle.clone());
    handle.or_else(|| pinned(id))
}

pub(super) fn focus_new(id: &str, window: &mut Window, cx: &mut App) {
    let handle = mint(cx);
    window.focus(&handle, cx);
    *PIN.lock().unwrap() = Some((id.to_string(), handle));
}

fn mint(cx: &mut App) -> FocusHandle {
    // div применяет tab_index только к автоматически созданным хэндлам.
    cx.focus_handle().tab_index(0).tab_stop(true)
}

/// Без смены фокуса одно сравнение; при смене обход только живых элементов.
pub(super) fn focused(window: &Window, cx: &App) -> Option<String> {
    let Some(focused) = window.focused(cx) else {
        VISITED.store(0, Ordering::Relaxed);
        *PIN.lock().unwrap() = None;
        return None;
    };
    if let Some((id, handle)) = PIN.lock().unwrap().as_ref()
        && *handle == focused
    {
        VISITED.store(1, Ordering::Relaxed);
        return Some(id.clone());
    }
    let mut visited = 0;
    let found = HANDLES.lock().unwrap().iter().find_map(|(id, entry)| {
        visited += 1;
        (entry.handle == focused).then(|| (id.clone(), entry.handle.clone()))
    });
    VISITED.store(visited, Ordering::Relaxed);
    let id = found.as_ref().map(|(id, _)| id.clone());
    *PIN.lock().unwrap() = found;
    id
}

pub(super) fn counts() -> (usize, usize) {
    let handles = HANDLES.lock().unwrap();
    let orphan = PIN
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|(id, _)| !handles.contains_key(id));
    (
        handles.len() + usize::from(orphan),
        VISITED.load(Ordering::Relaxed),
    )
}

pub(super) fn ids() -> Vec<String> {
    let mut ids: Vec<_> = HANDLES.lock().unwrap().keys().cloned().collect();
    ids.extend(PIN.lock().unwrap().as_ref().map(|(id, _)| id.clone()));
    ids.sort();
    ids.dedup();
    ids
}

#[cfg(test)]
pub(super) fn reset() {
    HANDLES.lock().unwrap().clear();
    *PIN.lock().unwrap() = None;
    VISITED.store(0, Ordering::Relaxed);
}
