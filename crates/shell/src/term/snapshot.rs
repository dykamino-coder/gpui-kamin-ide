//! Keep the last complete screen while the parser is mutating the grid.

use super::{TermSession, colors, screen};
use alacritty_terminal::grid::Scroll;
use std::{cell::RefCell, rc::Rc, sync::atomic::Ordering::SeqCst};

pub(super) type Cache = RefCell<Option<(colors::Ink, Rc<screen::Screen>)>>;

impl TermSession {
    pub fn screen(&self, ink: &colors::Ink) -> Rc<screen::Screen> {
        self.shared.set_ink(*ink);
        self.shared.pending.store(false, SeqCst);
        let mut cache = self.cache.borrow_mut();
        if self.shared.dirty.load(SeqCst) || cache.as_ref().is_none_or(|(old, _)| old != ink) {
            if let Ok(mut grid) = self.term.try_lock() {
                self.shared.dirty.store(false, SeqCst);
                if self.shared.reset.swap(false, SeqCst) {
                    grid.selection = None;
                    grid.scroll_display(Scroll::Bottom);
                }
                let snapshot = screen::capture(&grid, ink);
                drop(grid);
                *cache = Some((*ink, Rc::new(snapshot)));
            } else {
                self.shared.changed(&self.writer.events);
            }
        }
        cache
            .as_ref()
            .map(|(_, screen)| screen.clone())
            .unwrap_or_else(|| {
                Rc::new(screen::Screen {
                    rows: vec![],
                    cursor: None,
                })
            })
    }
}
