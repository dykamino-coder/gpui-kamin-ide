//! Владение фокус-хэндлами колец: хэндл живёт столько же, сколько
//! нарисованный элемент, как состояние элемента в gpui (`div.rs:2651-2678`,
//! перенос `rendered_frame → next_frame` в `window.rs`).
//!
//! Владелец — вью, который рисует элемент: [`FocusScope`] с двумя поколениями
//! (нарисовано в прошлом рендере / в этом). Корневая область принадлежит
//! `RootView`; кэшированный вью (дерево файлов) держит свою, потому что gpui
//! переигрывает его прошлый вывод без `render` — хэндлы этого вывода должны
//! жить, пока он на экране, и умереть вместе с вью. Элемент в фокусе держит
//! ещё один слот — PIN — пока на нём фокус окна, даже когда он не нарисован
//! (уехал из виртуального списка, удалён, свёрнут родитель). Поэтому хэндлов
//! всегда не больше, чем нарисованных элементов, плюс один.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::mem;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex, Weak};

use gpui::{App, EntityId, FocusHandle, Window};

#[derive(Default)]
struct Gen {
    /// Нарисованы в прошлом рендере области и ещё не встречены в этом.
    prev: HashMap<String, FocusHandle>,
    /// Нарисованы в этом рендере; между рендерами — ровно то, что на экране.
    next: HashMap<String, FocusHandle>,
    /// id, нарисованные без хэндла: их чеканит `flush`.
    pending: HashSet<String>,
    /// Вью-владелец: после чеканки его надо перерисовать — кэшированный вью
    /// сам не перерисуется на `notify` корня.
    owner: Option<EntityId>,
}

type Shared = Arc<Mutex<Gen>>;

static ROOT: LazyLock<Shared> = LazyLock::new(Shared::default);
/// Области вью, кроме корня. Слабые: область умирает вместе с вью.
static SCOPES: Mutex<Vec<Weak<Mutex<Gen>>>> = Mutex::new(Vec::new());
/// Хэндл элемента в фокусе окна, пока фокус на нём.
static PIN: Mutex<Option<(String, FocusHandle)>> = Mutex::new(None);
/// Сколько записей осмотрел последний `focused` (счётчик для probe и тестов).
static VISITED: AtomicUsize = AtomicUsize::new(0);

thread_local! {
    /// Стек областей, чей `render` идёт сейчас; пусто — корень.
    static CURRENT: RefCell<Vec<Shared>> = const { RefCell::new(Vec::new()) };
}

impl Gen {
    /// Начало рендера области: то, что не нарисовал прошлый рендер, уходит.
    fn begin(&mut self) {
        drop(mem::replace(&mut self.prev, mem::take(&mut self.next)));
    }

    /// Конец рендера: не нарисованное в нём больше не нужно.
    fn end(&mut self) {
        self.prev.clear();
    }

    fn find(&self, id: &str) -> Option<&FocusHandle> {
        self.next.get(id).or_else(|| self.prev.get(id))
    }

    fn len(&self) -> usize {
        self.next.len() + self.prev.len()
    }
}

/// Фокус-область вью, который рисует фокусируемые элементы сам, а не через
/// `RootView::render` (кэшированный вью). Поле вью: умирает вместе с ним.
pub struct FocusScope(Shared);

impl FocusScope {
    pub fn new(owner: EntityId) -> Self {
        let scope = Arc::new(Mutex::new(Gen {
            owner: Some(owner),
            ..Gen::default()
        }));
        let mut scopes = SCOPES.lock().unwrap();
        scopes.retain(|scope| scope.strong_count() > 0);
        scopes.push(Arc::downgrade(&scope));
        Self(scope)
    }

    /// Начать рендер области; гард завершает его при выходе из `render`.
    pub fn enter(&self) -> ScopeGuard {
        self.0.lock().unwrap().begin();
        CURRENT.with(|current| current.borrow_mut().push(self.0.clone()));
        ScopeGuard(self.0.clone())
    }
}

pub struct ScopeGuard(Shared);

impl Drop for ScopeGuard {
    fn drop(&mut self) {
        CURRENT.with(|current| current.borrow_mut().pop());
        self.0.lock().unwrap().end();
    }
}

/// Корень + живые области вью. Мёртвые ссылки выбрасываются здесь же.
fn scopes() -> Vec<Shared> {
    let mut out = vec![ROOT.clone()];
    let mut scopes = SCOPES.lock().unwrap();
    scopes.retain(|scope| match scope.upgrade() {
        Some(scope) => {
            out.push(scope);
            true
        }
        None => false,
    });
    out
}

fn pinned(id: &str) -> Option<FocusHandle> {
    PIN.lock()
        .unwrap()
        .as_ref()
        .filter(|(pin, _)| pin == id)
        .map(|(_, handle)| handle.clone())
}

pub(super) fn begin_root() {
    ROOT.lock().unwrap().begin();
}

pub(super) fn end_root() {
    ROOT.lock().unwrap().end();
}

/// Хэндл элемента, который рисуется сейчас в текущей области. `None` —
/// хэндла ещё нет: элемент рисуется без него, `flush` отчеканит.
pub(super) fn attach(id: &str) -> Option<FocusHandle> {
    let scope = CURRENT
        .with(|current| current.borrow().last().cloned())
        .unwrap_or_else(|| ROOT.clone());
    // Замки PIN и области не вкладываются: probe читает их с другого потока.
    let found = {
        let mut scope = scope.lock().unwrap();
        if let Some(handle) = scope.next.get(id) {
            return Some(handle.clone());
        }
        scope.prev.remove(id)
    };
    let handle = found.or_else(|| pinned(id));
    let mut scope = scope.lock().unwrap();
    match handle {
        Some(handle) => {
            scope.next.insert(id.to_string(), handle.clone());
            Some(handle)
        }
        None => {
            scope.pending.insert(id.to_string());
            None
        }
    }
}

/// Живой хэндл по id: нарисованный любой областью или закреплённый фокусом.
pub(super) fn lookup(id: &str) -> Option<FocusHandle> {
    scopes()
        .iter()
        .find_map(|scope| scope.lock().unwrap().find(id).cloned())
        .or_else(|| pinned(id))
}

/// Сфокусировать id, которого сейчас нет на экране: хэндл чеканится сразу и
/// закрепляется фокусом; элемент подхватит его, когда будет нарисован.
pub(super) fn focus_new(id: &str, window: &mut Window, cx: &mut App) {
    let handle = mint(cx);
    window.focus(&handle, cx);
    *PIN.lock().unwrap() = Some((id.to_string(), handle));
}

fn mint(cx: &mut App) -> FocusHandle {
    // `.tab_index()` элемента применяется только к автоматически
    // созданному хэндлу (`div.rs`); свой помечаем сами, иначе он попадает в
    // `tab_stops` как НЕ-остановка и Tab его пропускает
    cx.focus_handle().tab_index(0).tab_stop(true)
}

/// id элемента в фокусе окна; закрепляет его хэндл (PIN) и отпускает
/// прежний. Без смены фокуса — одно сравнение; при смене — обход только
/// живых записей.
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
    let mut found = None;
    'scan: for scope in scopes() {
        let scope = scope.lock().unwrap();
        for (id, handle) in scope.next.iter().chain(scope.prev.iter()) {
            visited += 1;
            if *handle == focused {
                found = Some((id.clone(), handle.clone()));
                break 'scan;
            }
        }
    }
    VISITED.store(visited, Ordering::Relaxed);
    let id = found.as_ref().map(|(id, _)| id.clone());
    // Прежний закреплённый хэндл, если его не рисуют, умирает здесь.
    *PIN.lock().unwrap() = found;
    id
}

/// Отчеканить хэндлы, запрошенные областями. Вью-владельцам с новыми
/// хэндлами заказывается перерисовка; `true` — новые есть у корня.
pub(super) fn flush(cx: &mut App) -> bool {
    let mut root = false;
    let pin = PIN.lock().unwrap().clone();
    for scope in scopes() {
        let (owner, minted) = {
            let mut scope = scope.lock().unwrap();
            let pending: Vec<String> = scope.pending.drain().collect();
            let mut minted = false;
            for id in pending {
                if scope.find(&id).is_none() {
                    let handle = match &pin {
                        Some((pinned, handle)) if *pinned == id => handle.clone(),
                        _ => mint(cx),
                    };
                    scope.next.insert(id, handle);
                    minted = true;
                }
            }
            (scope.owner, minted)
        };
        match (minted, owner) {
            (true, Some(owner)) => cx.notify(owner),
            (true, None) => root = true,
            _ => {}
        }
    }
    root
}

/// (живые хэндлы, записи, осмотренные последним `focused`).
pub(super) fn counts() -> (usize, usize) {
    let scopes = scopes();
    let live: usize = scopes.iter().map(|s| s.lock().unwrap().len()).sum();
    let pin = PIN.lock().unwrap().as_ref().map(|(id, _)| id.clone());
    let orphan =
        pin.is_some_and(|id| !scopes.iter().any(|s| s.lock().unwrap().find(&id).is_some()));
    (live + usize::from(orphan), VISITED.load(Ordering::Relaxed))
}

/// Все живые id (для probe), по порядку.
pub(super) fn ids() -> Vec<String> {
    let mut ids: Vec<String> = scopes()
        .iter()
        .flat_map(|s| {
            let s = s.lock().unwrap();
            s.next
                .keys()
                .chain(s.prev.keys())
                .cloned()
                .collect::<Vec<_>>()
        })
        .collect();
    ids.extend(PIN.lock().unwrap().as_ref().map(|(id, _)| id.clone()));
    ids.sort();
    ids.dedup();
    ids
}

#[cfg(test)]
pub(super) fn reset() {
    *ROOT.lock().unwrap() = Gen::default();
    SCOPES.lock().unwrap().clear();
    *PIN.lock().unwrap() = None;
    VISITED.store(0, Ordering::Relaxed);
    CURRENT.with(|current| current.borrow_mut().clear());
}
