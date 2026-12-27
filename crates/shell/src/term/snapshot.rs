//! Cache the visible rows, search matches and scrollbar as a single grid revision.

use super::{
    TermSession,
    colors::Ink,
    screen::{self, Screen},
    search::Find,
};
use alacritty_terminal::grid::Scroll;
use std::{cell::RefCell, rc::Rc, sync::atomic::Ordering::SeqCst};

pub(super) type Cache = RefCell<Option<Frame>>;
pub(super) struct Frame {
    ink: Ink,
    search: Option<(String, bool)>,
    screen: Rc<Screen>,
}

impl TermSession {
    pub fn screen(&self, ink: &Ink, find: Option<&mut Find>) -> Rc<Screen> {
        self.shared.set_ink(*ink);
        self.shared.pending.store(false, SeqCst);
        let mut cache = self.cache.borrow_mut();
        if let Some(last) = cache.as_ref()
            && !self.shared.dirty.load(SeqCst)
            && last.ink == *ink
            && last
                .search
                .as_ref()
                .map(|(query, case)| (query.as_str(), *case))
                == find.as_ref().map(|f| (f.query.as_str(), f.case))
        {
            return last.screen.clone();
        }
        let Ok(mut grid) = self.term.try_lock() else {
            self.shared.changed(&self.writer.events);
            return cache
                .as_ref()
                .map(|last| last.screen.clone())
                .unwrap_or_default();
        };
        self.shared.dirty.store(false, SeqCst);
        if self.shared.reset.swap(false, SeqCst) {
            grid.selection = None;
            grid.scroll_display(Scroll::Bottom);
        }
        let mut screen = screen::capture(&grid, ink);
        let search = find.map(|f| {
            for (row, from, to) in f.visible(&grid) {
                if let Some(line) = screen.rows.get_mut(row) {
                    line.found.push((from, to));
                }
            }
            (f.query.clone(), f.case)
        });
        drop(grid);
        let screen = Rc::new(screen);
        *cache = Some(Frame {
            ink: *ink,
            search,
            screen: screen.clone(),
        });
        screen
    }
}
