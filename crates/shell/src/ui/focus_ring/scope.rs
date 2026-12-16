//! Владелец фокус-хэндлов колец — вью, который рисует элемент: хэндл живёт
//! столько же, сколько нарисованный элемент, как состояние элемента в gpui
//! (`div.rs:2651-2678`, перенос `rendered_frame → next_frame` в `window.rs`).
//!
//! Область — два поколения: нарисовано в прошлом рендере / в этом. Корневая
//! область принадлежит `RootView` (`begin_frame`/`end_frame`). Кэшированный
//! вью (дерево файлов) держит свою [`FocusScope`]: gpui переигрывает его
//! прошлый вывод без `render`, и хэндлы этого вывода должны жить, пока он на
//! экране, и умереть вместе с вью.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::mem;
use std::sync::{Arc, LazyLock, Mutex, Weak};

use gpui::{EntityId, FocusHandle};

#[derive(Default)]
pub(super) struct Gen {
    /// Нарисованы в прошлом рендере области и ещё не встречены в этом.
    pub(super) prev: HashMap<String, FocusHandle>,
    /// Нарисованы в этом рендере; между рендерами — ровно то, что на экране.
    pub(super) next: HashMap<String, FocusHandle>,
    /// id, нарисованные без хэндла: их чеканит `flush`.
    pub(super) pending: HashSet<String>,
    /// Вью-владелец: после чеканки его надо перерисовать — кэшированный вью
    /// сам не перерисуется на `notify` корня. `None` — корень.
    pub(super) owner: Option<EntityId>,
}

pub(super) type Shared = Arc<Mutex<Gen>>;

static ROOT: LazyLock<Shared> = LazyLock::new(Shared::default);
/// Области вью, кроме корня. Слабые: область умирает вместе с вью.
static SCOPES: Mutex<Vec<Weak<Mutex<Gen>>>> = Mutex::new(Vec::new());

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

    pub(super) fn find(&self, id: &str) -> Option<&FocusHandle> {
        self.next.get(id).or_else(|| self.prev.get(id))
    }

    pub(super) fn len(&self) -> usize {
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

/// Область, чей рендер идёт сейчас.
pub(super) fn current() -> Shared {
    CURRENT
        .with(|current| current.borrow().last().cloned())
        .unwrap_or_else(|| ROOT.clone())
}

/// Корень + живые области вью. Мёртвые ссылки выбрасываются здесь же.
pub(super) fn scopes() -> Vec<Shared> {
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

pub(super) fn begin_root() {
    ROOT.lock().unwrap().begin();
}

pub(super) fn end_root() {
    ROOT.lock().unwrap().end();
}

#[cfg(test)]
pub(super) fn reset() {
    *ROOT.lock().unwrap() = Gen::default();
    SCOPES.lock().unwrap().clear();
    CURRENT.with(|current| current.borrow_mut().clear());
}
