//! Жизнь тоста в стеке: показ с каунтдауном, снятие в две фазы, ответ
//! ожидающему запросу хоста и владелец, с закрытием которого тост уходит.
//!
//! События сюда передаёт `overlays.rs` (маршрут не меняется).

use crate::host_link::ShellEvent;
use crate::root::RootView;
use crate::ui::toasts::Toast;

impl RootView {
    /// Показать тост (повторный id заменяет карточку).
    pub(crate) fn push_toast(&mut self, t: Toast) {
        // Общий таймер приостанавливается на hover/focus; ошибки постоянны.
        // Общий планировщик шлёт ExpireToast, UI повторно проверяет таймер:
        // наведение после постановки события в очередь отменяет истечение.
        // The quit flow already asks what to do about unconfirmed saves.
        if t.id == "storage:webview-view-states"
            && (self.pending_quit
                || self.saving_for_quit.is_some()
                || self.modal.as_ref().is_some_and(|m| {
                    matches!(m.action, crate::ui::modal::ModalAction::QuitWithoutSaving)
                }))
        {
            return;
        }
        self.record_toast(&t);
        let timer = std::sync::Arc::new(crate::ui::toasts::ToastTimer::new(
            t.sticky,
            &t.severity,
            t.life_ms(),
        ));
        if !timer.persistent() {
            let tx = self.tx.clone();
            let id = t.id.clone();
            timer.arm(move |timer| {
                let _ = tx.try_send(ShellEvent::ExpireToast(id.clone(), timer));
            });
        }
        if let Some(old) = self.toast_timers.insert(t.id.clone(), timer) {
            old.closing
                .store(true, std::sync::atomic::Ordering::Relaxed);
            old.cancel_expiry();
        }
        self.toasts.retain(|x| x.id != t.id);
        self.toasts.push(t);
    }

    /// Тост, который живёт не дольше владельца `owner`.
    pub(crate) fn push_owned_toast(&mut self, t: Toast, owner: &str) {
        self.toast_owners.own(&t.id, owner);
        self.push_toast(t);
    }

    /// Владелец закрыт: его тосты (и вложенных путей) уходят обычным снятием —
    /// со slide-out и ответом `null` ожидающему запросу хоста.
    pub(crate) fn close_owned_toasts(&mut self, owner: &str) {
        for id in self.toast_owners.owned_by(owner) {
            let _ = self.tx.try_send(ShellEvent::DismissToast(id));
        }
    }

    /// Фаза 1 снятия: closing → slide-out (toast_card) → ToastGone удаляет.
    /// Повторный Dismiss во время slide-out глушится swap'ом.
    pub(crate) fn dismiss_toast(&mut self, id: String) {
        if let Some(tm) = self.toast_timers.get(&id) {
            if !tm.closing.swap(true, std::sync::atomic::Ordering::Relaxed) {
                tm.cancel_expiry();
                let tx = self.tx.clone();
                let timer = tm.clone();
                std::thread::spawn(move || {
                    // Слак поверх slide-out: кадр с финальной фазой
                    // анимации должен успеть отрисоваться до удаления.
                    const TOAST_GONE_SLACK_MS: u64 = 30;
                    std::thread::sleep(std::time::Duration::from_millis(
                        crate::ui::toasts::TOAST_OUT_MS + TOAST_GONE_SLACK_MS,
                    ));
                    let _ = tx.try_send(ShellEvent::ToastGone(id, timer));
                });
            }
        } else {
            self.finish_toast(&id);
        }
    }

    /// Повторная проверка на UI-потоке отменяет уже поставленное истечение при hover/focus.
    pub(crate) fn expire_toast(
        &mut self,
        id: String,
        timer: std::sync::Arc<crate::ui::toasts::ToastTimer>,
    ) {
        if self
            .toast_timers
            .get(&id)
            .is_some_and(|current| std::sync::Arc::ptr_eq(current, &timer))
            && timer.expired()
        {
            self.dismiss_toast(id);
        }
    }

    /// Старое событие удаления не может удалить новую карточку с тем же id.
    pub(crate) fn remove_toast(
        &mut self,
        id: String,
        timer: std::sync::Arc<crate::ui::toasts::ToastTimer>,
    ) {
        if self
            .toast_timers
            .get(&id)
            .is_some_and(|current| std::sync::Arc::ptr_eq(current, &timer))
        {
            self.toast_timers.remove(&id);
            self.finish_toast(&id);
        }
    }

    /// Снять тосты `shell.showMessage`, ждущие выбора: их соединение оборвалось,
    /// и ответить на них уже нельзя. Ответ `null` при снятии не нужен.
    pub(crate) fn drop_host_waits(&mut self) {
        let waiting: Vec<String> = self
            .toasts
            .iter()
            .filter(|t| pending_shell_reply(&t.id, false).is_some())
            .map(|t| t.id.clone())
            .collect();
        for id in waiting {
            self.answered_toasts.insert(id.clone());
            let _ = self.tx.try_send(ShellEvent::DismissToast(id));
        }
    }

    /// Окончательно снять тост: убрать карточку и — если это `shell.showMessage`
    /// с кнопками, чей ответ ещё не ушёл, — завершить ожидающий запрос хоста.
    pub(crate) fn finish_toast(&mut self, id: &str) {
        self.toast_owners.forget(id);
        let answered = self.answered_toasts.remove(id);
        if let Some(req_id) = pending_shell_reply(id, answered) {
            respond_to_host(req_id, serde_json::Value::Null);
        }
        self.toasts.retain(|x| x.id != id);
    }
}

/// Какой запрос хоста остался без ответа к моменту ОКОНЧАТЕЛЬНОГО снятия тоста.
///
/// `shell.showMessage` с кнопками откладывает ответ и ждёт выбора. Отвечала
/// раньше только сама карточка — клик по кнопке и по крестику. Тост, снятый
/// любым другим путём, оставлял запрос висеть навсегда: у расширения обещание
/// `showInformationMessage` не завершалось никогда.
pub(crate) fn pending_shell_reply(id: &str, answered: bool) -> Option<u64> {
    if answered {
        return None;
    }
    id.strip_prefix("shellreq-")?.parse::<u64>().ok()
}

pub(super) fn respond_to_host(ticket: u64, value: serde_json::Value) {
    crate::host::deferred::reply(ticket, value);
}

#[cfg(test)]
#[path = "overlays_toast_reply_tests.rs"]
mod toast_reply_tests;
