//! Nested bands keep their own inputs beside the containing text line.

use super::{OpenBox, RunPainter, Scene};

impl Scene {
    /// A text line owns its band commands too. Keep the inner band's run
    /// independently; ordinary nested box painters still refuse.
    pub(crate) fn suspend_host_for_band(&mut self, painter: RunPainter) -> Option<OpenBox> {
        if matches!(painter, RunPainter::Band(_))
            && self
                .book
                .open_box
                .as_ref()
                .is_some_and(|b| matches!(b.env.painter, RunPainter::Host(_)))
        {
            self.book.open_box.take()
        } else {
            None
        }
    }

    pub(crate) fn restore_host(&mut self, host: Option<OpenBox>) {
        if let Some(host) = host {
            debug_assert!(self.book.open_box.is_none());
            self.book.open_box = Some(host);
        }
    }
}
