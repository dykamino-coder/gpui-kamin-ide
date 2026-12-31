//! Нужен ли кадр окна после события состояния.
//!
//! Каждый `true` — кадр всего окна через насос (`web/pump.rs`). Ошибиться в
//! сторону `true` безопасно (лишний кадр), в сторону `false` — нет (устаревшая
//! картинка), поэтому исключения ЯВНЫЕ и короткие: вывод скрытого терминала, доставка
//! страницам, пустые маршруты и повторные признаки жизни вью.

use std::collections::HashSet;

use crate::events::{TermEvent, TreeEvent};
use crate::host_link::ShellEvent;

/// `alive` — полные ключи вью, чей скрипт уже отчитался (`RootView::webviews_alive`);
/// `terminal_shown` — терминал сейчас на экране.
pub(super) fn needs_frame(
    event: &ShellEvent,
    alive: &HashSet<String>,
    terminal_shown: bool,
) -> bool {
    match event {
        // Страница шлёт признак жизни с КАЖДЫМ своим сообщением (опросы чата,
        // `pty-resize` консоли — около одного в секунду в простое). Состояние
        // меняет только первый: с вью снимается обложка загрузки. Иначе
        // простаивающее окно перерисовывалось целиком на каждое сообщение
        // страницы.
        ShellEvent::Term(TermEvent::WebviewAlive(id)) => {
            crate::host::webview_owner::active(id)
                && !alive.contains(&crate::host::webview_owner::key(id))
        }
        // Вывод меняет только сетку терминала.
        ShellEvent::Term(TermEvent::TermWakeup { .. }) => terminal_shown,
        _ => !matches!(
            event,
            // JS в страницы: исполняется в CEF, поля RootView не трогает.
            ShellEvent::Term(TermEvent::WvJs { .. })
                // Маршрут «в сторы следующих фаз» — пустой обработчик.
                | ShellEvent::HostEvent { .. }
                | ShellEvent::HostRpc { .. }
                // Keys go to a page: the window has nothing to draw.
                | ShellEvent::Chosen(_)
                | ShellEvent::ToolClicked(_)
                // Перечитка листингов: только исходящие запросы, мутации
                // придут отдельными DirListing.
                | ShellEvent::Tree(TreeEvent::RefreshTree)
                // The same, and the open files are named in an event of their own.
                | ShellEvent::Tree(TreeEvent::DiskChanged(_))
        ),
    }
}

impl crate::root::RootView {
    pub(super) fn needs_event_frame(&self, event: &ShellEvent) -> bool {
        match event {
            // A tooltip reports itself each time it is drawn. A frame for a
            // report that changes nothing would draw it again, without end.
            ShellEvent::TooltipShow(text, ..) => return self.shows_new_tooltip(text),
            ShellEvent::TooltipHide => return self.tooltip_live.is_some(),
            ShellEvent::PressReleased | ShellEvent::GestureEnded => return self.pressed(),
            _ => {}
        }
        needs_frame(
            event,
            &self.webviews_alive,
            self.terminal_output_visible(event),
        )
    }

    pub(super) fn terminal_output_visible(&self, event: &ShellEvent) -> bool {
        match event {
            ShellEvent::Term(TermEvent::TermWakeup { id, title: false }) => {
                self.term
                    .terminals
                    .get(self.term.term_active)
                    .is_some_and(|t| t.id == *id)
                    && self.terminal_shown()
            }
            ShellEvent::Term(TermEvent::TermWakeup { id, title: true }) => {
                self.term.terminals.iter().any(|t| t.id == *id) && self.terminal_shown()
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::needs_frame;
    use crate::events::{TermEvent, TreeEvent};
    use crate::host_link::ShellEvent;
    use std::collections::HashSet;

    fn alive(ids: &[&str]) -> HashSet<String> {
        ids.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn only_the_first_sign_of_life_of_a_view_needs_a_frame() {
        let _serial = crate::host::view_resolution::serial_test();
        let chat = crate::host::webview_owner::key("claudeBridgeChat");
        let console = crate::host::webview_owner::key("claudeBridgeConsoleView");
        let event = ShellEvent::Term(TermEvent::WebviewAlive(chat.clone()));
        assert!(needs_frame(&event, &alive(&[]), false));
        assert!(needs_frame(&event, &alive(&[&console]), false));
        assert!(!needs_frame(&event, &alive(&[&chat]), false));
    }

    #[test]
    fn idle_traffic_needs_no_frame_and_state_changes_do() {
        let none = alive(&[]);
        assert!(!needs_frame(
            &ShellEvent::Tree(TreeEvent::RefreshTree),
            &none,
            true
        ));
        assert!(needs_frame(&ShellEvent::WsConnected, &none, false));
    }

    #[test]
    fn terminal_output_is_drawn_while_the_terminal_is_shown() {
        let output = ShellEvent::Term(TermEvent::TermWakeup {
            id: 1,
            title: false,
        });
        assert!(needs_frame(&output, &alive(&[]), true));
        assert!(!needs_frame(&output, &alive(&[]), false));
    }
}
