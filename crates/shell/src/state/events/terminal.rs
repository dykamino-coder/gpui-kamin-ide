//! Терминал: профили, ввод, скролл, меню профилей, закрытие вкладок.
//!
//! Кого сюда зовут — решает `state/events/dispatch.rs`; связку
//! «вариант события → модуль» проверяет `scripts/check_event_routing.py`.

use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use gpui::{Context, px};

use crate::root::RootView;

impl RootView {
    /// Терминал: профили, ввод, скролл, меню профилей, закрытие вкладок.
    pub(crate) fn apply_terminal(&mut self, event: ShellEvent, cx: &mut Context<Self>) {
        match event {
            // Кадр заказывает насос (`frame_need`).
            ShellEvent::Term(TermEvent::TermWakeup { title: false, .. }) => {
                if self.terminal_output_visible(&event) {
                    self.term_find_recount(cx);
                }
            }
            ShellEvent::Term(TermEvent::TermWakeup { id, title: true }) => {
                if let Some(term) = self.term.terminals.iter().find(|t| t.id == id) {
                    term.acknowledge_title();
                }
            }
            ShellEvent::Term(TermEvent::TermError { id, op, message }) => {
                let detail = format!("Terminal {id} {op} failed: {message}");
                if let Some(term) = self.term.terminals.iter_mut().find(|t| t.id == id) {
                    term.failed |= op == "spawn";
                    term.error = Some(detail.clone());
                }
                self.push_syslog("error", "terminal", &detail);
            }
            ShellEvent::Term(TermEvent::TermExited { id, code, elapsed }) => {
                self.terminal_exited(id, code, elapsed)
            }
            ShellEvent::Term(TermEvent::TermRestart(id)) => self.restart_terminal_by_id(id),
            ShellEvent::Term(TermEvent::TermClipboard(text)) => {
                cx.write_to_clipboard(gpui::ClipboardItem::new_string(text));
            }
            ShellEvent::Term(TermEvent::TermProfilesChanged) => {}
            ShellEvent::Term(TermEvent::TermEnsureShell) => {
                self.term.spawn_pending = false;
                if self.terminal_shown() && self.term.terminals.is_empty() {
                    let id = self.term.term_default_shell.as_deref().unwrap_or_default();
                    if let Some(profile) = crate::term::profile_by_id(id) {
                        let cwd = self.term.pending_cwd.take();
                        self.spawn_shell_in(profile, cwd);
                    }
                }
            }
            ShellEvent::Term(TermEvent::TermInput(s)) => {
                if let Some(t) = self.term.terminals.get_mut(self.term.term_active) {
                    t.write(s.as_bytes());
                }
            }
            ShellEvent::Term(TermEvent::TermTabScroll(delta)) => {
                // Шеврон листает СТРАНИЦУ: `page = max(32, floor(clientWidth
                // × 0.8))`, `scrollLeft ± page` с клампом по `scrollWidth`
                // (`TerminalToolbar.tsx:70-79`)
                const SCROLL_PAGE_RATIO: f32 = 0.8;
                const SCROLL_MIN_PAGE_PX: f32 = 32.0;
                let view_w = f32::from(self.term.term_tab_scroll.bounds().size.width);
                let page = (view_w * SCROLL_PAGE_RATIO).floor().max(SCROLL_MIN_PAGE_PX);
                let max = f32::from(self.term.term_tab_scroll.max_offset().x);
                let cur = -f32::from(self.term.term_tab_scroll.offset().x);
                let next = (cur + page * delta as f32).clamp(0.0, max);
                self.term
                    .term_tab_scroll
                    .set_offset(gpui::point(px(-next), self.term.term_tab_scroll.offset().y));
            }
            ShellEvent::Term(TermEvent::TermPaste(id)) => {
                self.term.term_menu_open = false;
                if self.active_terminal().is_some_and(|term| term.id == id)
                    && let Some(text) = cx.read_from_clipboard().and_then(|item| item.text())
                {
                    self.terminal_paste(text);
                }
            }
            ShellEvent::Term(TermEvent::TermSkipPasteWarning(skip)) => {
                self.term.term_menu_open = false;
                self.term.skip_paste_warning = skip;
                crate::layout_store::save_patch(
                    serde_json::json!({"skipTerminalPasteWarning":skip}),
                );
            }
            ShellEvent::Term(TermEvent::TermSetDefaultShell(id)) => {
                crate::layout_store::save_patch(serde_json::json!({ "defaultShellId": &id }));
                self.term.term_default_shell = Some(id);
            }
            ShellEvent::Term(TermEvent::TermNew(profile_id)) => {
                self.term.term_menu_open = false;
                if let Some(profile) = crate::term::profile_by_id(&profile_id) {
                    self.spawn_shell(profile);
                }
            }
            ShellEvent::Term(TermEvent::TermScroll(n)) => {
                if let Some(t) = self.term.terminals.get_mut(self.term.term_active) {
                    t.scroll(alacritty_terminal::grid::Scroll::Delta(n));
                }
            }
            ShellEvent::Term(TermEvent::TermSelect(id)) => {
                let Some(i) = self.terminal_index(id) else {
                    return;
                };
                self.term.activate_tab(i);
                self.term_find_recount(cx);
            }
            ShellEvent::Term(TermEvent::TermClose(id)) => {
                let Some(i) = self.terminal_index(id) else {
                    return;
                };
                self.close_terminal(i);
            }
            ShellEvent::Term(TermEvent::ToggleTermMenu) => {
                self.term.term_menu_open = self.toggles_open("term_menu")
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }

    fn terminal_index(&self, id: u64) -> Option<usize> {
        tab_index(self.term.terminals.iter().map(|t| t.id), id)
    }

    fn close_terminal(&mut self, i: usize) {
        if i >= self.term.terminals.len() {
            return;
        }
        self.term.terminals.remove(i);
        // Таб левее активного: активным остаётся тот же терминал.
        if i < self.term.term_active || self.term.term_active >= self.term.terminals.len() {
            self.term.term_active = self.term.term_active.saturating_sub(1);
        }
    }

    /// `exit` закрывает таб. Ошибка и шелл, умерший сразу, остаются на экране:
    /// иначе причина исчезла бы вместе с табом.
    fn terminal_exited(&mut self, id: u64, code: u32, elapsed: std::time::Duration) {
        const TOO_SOON: std::time::Duration = std::time::Duration::from_secs(2);
        let Some(i) = self.terminal_index(id) else {
            return;
        };
        let term = &mut self.term.terminals[i];
        term.exit = Some(code);
        if code == 0 && elapsed > TOO_SOON && term.error.is_none() {
            self.close_terminal(i);
        }
    }

    pub(crate) fn restart_terminal(&mut self) {
        if let Some(term) = self.term.terminals.get(self.term.term_active) {
            self.restart_terminal_by_id(term.id);
        }
    }

    fn restart_terminal_by_id(&mut self, id: u64) {
        let Some(i) = self.terminal_index(id) else {
            return;
        };
        let Some(old) = self
            .term
            .terminals
            .get(i)
            .filter(|t| t.exit.is_some() || t.failed)
        else {
            return;
        };
        match crate::term::TermSession::spawn(&old.profile, old.cwd.as_deref(), self.tx.clone()) {
            Ok(term) => self.term.terminals[i] = term,
            Err(e) => self.push_syslog("error", "terminal", &format!("spawn failed: {e}")),
        }
    }
}

fn tab_index(mut ids: impl Iterator<Item = u64>, id: u64) -> Option<usize> {
    ids.position(|candidate| candidate == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exit_before_close_cannot_retarget_the_neighbour() {
        let mut tabs = vec![41, 42, 43];
        let queued = TermEvent::TermClose(tabs[1]);
        tabs.remove(0);
        let TermEvent::TermClose(id) = queued else {
            unreachable!()
        };
        let index = tab_index(tabs.iter().copied(), id).unwrap();
        assert_eq!(tabs.remove(index), 42);
        assert_eq!(tab_index(tabs.iter().copied(), id), None);
        assert_eq!(tabs, [43]);
    }
}
