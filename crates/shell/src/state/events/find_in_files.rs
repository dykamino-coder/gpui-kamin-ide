//! Обработка событий: панель «Найти в файлах» — открытие, закрытие, результаты.
//!
//! Вызывается диспетчером `state/events/dispatch.rs`. Состояние панели живёт
//! в `RootView.sov` рядом с остальными оверлеями поиска.

use crate::events::EdEvent;
use crate::host_link::ShellEvent;

use crate::root::RootView;

impl RootView {
    pub(crate) fn retry_indexed_search(&mut self) {
        if let Some((query, id)) = self.sov.retry_after_walk() {
            crate::host_link::request_find_in_files(
                self.tx.clone(),
                query,
                self.sov.fif_gen,
                Some(id),
            );
        }
    }

    pub(crate) fn activate_quick_hit(&mut self, generation: u64, index: usize) {
        if self.sov.quickopen_open
            && self.sov.qo_gen == generation
            && let Some(hit) = self.sov.quickopen_results.get(index)
        {
            let _ = self
                .tx
                .try_send(ShellEvent::Ed(EdEvent::OpenFile(hit.abs.clone())));
            let _ = self
                .tx
                .try_send(ShellEvent::Ed(EdEvent::SetFileMode("files")));
            self.sov.close_quick_open();
        }
    }

    pub(crate) fn activate_find_hit(&mut self, generation: u64, index: usize) {
        if self.sov.can_activate_find(generation)
            && let Some(hit) = self.sov.fif_results.get(index)
        {
            let _ = self.tx.try_send(ShellEvent::Ed(EdEvent::OpenFileAt(
                hit.abs.clone(),
                hit.line,
            )));
            let _ = self
                .tx
                .try_send(ShellEvent::Ed(EdEvent::SetFileMode("files")));
            self.sov.close_find();
        }
    }

    /// Панель «Найти в файлах»: открытие, закрытие, приём результатов.
    pub(crate) fn apply_find_in_files(&mut self, event: ShellEvent) {
        match event {
            ShellEvent::ToggleFindInFiles => {
                self.sov.toggle_find();
            }
            ShellEvent::CloseFindInFiles => {
                self.sov.close_find();
            }
            ShellEvent::ActivateFindHit(g, i) => {
                self.activate_find_hit(g, i);
            }
            ShellEvent::FindInFilesResults(g, report) if self.sov.accepts_find(g) => {
                self.sov.pending_walk = report.as_ref().and_then(|r| r.pending_walk());
                self.sov.fif_summary = report
                    .as_ref()
                    .map(|r| r.summary())
                    .unwrap_or_else(|| "Search failed. Check the connection and try again.".into());
                self.sov
                    .install_hits(report.map(|r| r.hits).unwrap_or_default());
                self.retry_indexed_search();
            }
            // Сюда диспетчер чужого не пришлёт
            _ => {}
        }
    }
}
