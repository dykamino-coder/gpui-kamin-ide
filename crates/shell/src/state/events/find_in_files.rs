//! Обработка событий: панель «Найти в файлах» — открытие, закрытие, результаты.
//!
//! Вызывается диспетчером `state/events/dispatch.rs`. Состояние панели живёт
//! в `RootView.sov` рядом с остальными оверлеями поиска.

use crate::host_link::ShellEvent;

use crate::root::RootView;

impl RootView {
    /// Панель «Найти в файлах»: открытие, закрытие, приём результатов.
    pub(crate) fn apply_find_in_files(&mut self, event: ShellEvent) {
        match event {
            ShellEvent::ToggleFindInFiles => {
                self.sov.toggle_find();
            }
            ShellEvent::CloseFindInFiles => {
                self.sov.close_find();
            }
            ShellEvent::FindInFilesResults(g, hits) if self.sov.accepts_find(g) => {
                self.sov.fif_results = hits;
                self.sov.fif_busy = false;
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }
}
