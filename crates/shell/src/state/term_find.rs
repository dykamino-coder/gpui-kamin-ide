//! Поиск в терминале: открыть, искать, перейти, закрыть.

use gpui::{Context, Entity, Focusable as _, Subscription, Window};
use gpui_component::input::{InputEvent, InputState, SelectAll};

use crate::root::RootView;
use crate::term::search::{Find, Found};

/// Вывод идёт потоком: счётчик догоняет его не чаще.
const RECOUNT: std::time::Duration = std::time::Duration::from_millis(250);

pub struct TermFind {
    pub(crate) find: Find,
    pub(crate) input: Entity<InputState>,
    _change: Subscription,
    recounting: bool,
}

impl RootView {
    pub(crate) fn term_find_open(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let selected = self.active_terminal().and_then(|t| t.selection_text());
        let seed = selected.filter(|text| !text.contains('\n'));
        let old = self.term.find.take();
        let case = old.as_ref().is_some_and(|f| f.find.case);
        let seed = seed.or(old.map(|f| f.find.query));
        let input = crate::ui::term_find::query_input(seed.clone(), window, cx);
        window.focus(&input.read(cx).focus_handle(cx), cx);
        window.dispatch_action(Box::new(SelectAll), cx);
        let change = cx.subscribe(&input, |this, input, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                let query = input.read(cx).value().to_string();
                this.term_find_query(&query, cx);
            }
        });
        self.term.find = Some(TermFind {
            find: Find::default(),
            input,
            _change: change,
            recounting: false,
        });
        self.with_find(|find, term| {
            find.set(&seed.unwrap_or_default(), case);
            find.recount(term);
        });
        cx.notify();
    }

    pub(crate) fn term_find_close(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.term.find = None;
        window.focus(&self.terminal_focus, cx);
        cx.notify();
    }

    /// Новый запрос ищется от низа экрана, а не от прежнего совпадения.
    fn term_find_query(&mut self, query: &str, cx: &mut Context<Self>) {
        self.with_find(|find, term| {
            find.set(query, find.case);
            term.selection = None;
            find.step(term, true);
        });
        cx.notify();
    }

    pub(crate) fn term_find_case(&mut self, cx: &mut Context<Self>) {
        self.with_find(|find, _| find.set(&find.query.clone(), !find.case));
        let query = self.term.find.as_ref().map(|f| f.find.query.clone());
        self.term_find_query(&query.unwrap_or_default(), cx);
    }

    pub(crate) fn term_find_step(&mut self, up: bool, cx: &mut Context<Self>) {
        self.with_find(|find, term| find.step(term, up));
        cx.notify();
    }

    /// Совпадения на экране активного терминала.
    pub(crate) fn term_find_visible(&mut self) -> Vec<Found> {
        let state = &mut self.term;
        let Some(open) = state.find.as_mut() else {
            return Vec::new();
        };
        let Some(session) = state.terminals.get(state.term_active) else {
            return Vec::new();
        };
        session
            .term
            .try_lock()
            .map(|grid| open.find.visible(&grid))
            .unwrap_or_default()
    }

    /// Пришёл вывод или сменился таб: счётчик пересчитывается.
    pub(crate) fn term_find_recount(&mut self, cx: &mut Context<Self>) {
        let Some(open) = self.term.find.as_mut().filter(|f| !f.recounting) else {
            return;
        };
        open.recounting = true;
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(RECOUNT).await;
            let _ = this.update(cx, |this, cx| {
                if let Some(open) = this.term.find.as_mut() {
                    open.recounting = false;
                }
                this.with_find(|find, term| find.recount(term));
                cx.notify();
            });
        })
        .detach();
    }

    fn with_find(
        &mut self,
        run: impl FnOnce(&mut Find, &mut alacritty_terminal::Term<crate::term::Proxy>),
    ) {
        let state = &mut self.term;
        if let (Some(open), Some(session)) =
            (state.find.as_mut(), state.terminals.get(state.term_active))
        {
            session.invalidate();
            run(&mut open.find, &mut session.term.lock().unwrap());
        }
    }
}
