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
        // Каунтдаун (8s или заказанный) с паузой на ховере: wall-clock в ToastTimer
        // (полосу 60fps ведёт repeat-анимация в toast_card), фоновый
        // поток лишь проверяет истечение и шлёт Dismiss (slide-out).
        let timer = std::sync::Arc::new(crate::ui::toasts::ToastTimer::default());
        if !t.sticky {
            let tx = self.tx.clone();
            let id = t.id.clone();
            let tm = timer.clone();
            let life = t.life_ms();
            std::thread::spawn(move || {
                use std::sync::atomic::Ordering;
                loop {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    if tm.closing.load(Ordering::Relaxed) {
                        break;
                    }
                    if tm.active_ms() >= life {
                        let _ = tx.try_send(ShellEvent::DismissToast(id));
                        break;
                    }
                }
            });
        }
        self.toast_timers.insert(t.id.clone(), timer);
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
                let tx = self.tx.clone();
                std::thread::spawn(move || {
                    // Слак поверх slide-out: кадр с финальной фазой
                    // анимации должен успеть отрисоваться до удаления.
                    const TOAST_GONE_SLACK_MS: u64 = 30;
                    std::thread::sleep(std::time::Duration::from_millis(
                        crate::ui::toasts::TOAST_OUT_MS + TOAST_GONE_SLACK_MS,
                    ));
                    let _ = tx.try_send(ShellEvent::ToastGone(id));
                });
            }
        } else {
            self.finish_toast(&id);
        }
    }
}
