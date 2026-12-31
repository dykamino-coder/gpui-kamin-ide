//! Keeping the reader on the same chat when the canvas changes.
use super::places::Place;
use crate::root::RootView;
use kamin_metrics as m;

impl RootView {
    pub(super) fn zen_kept(&self, active: Option<String>) -> Option<String> {
        let (top, height) = (self.zen.scrolled(), self.zen.size.1);
        let seen = |place: &Place| place.y + place.h > top && place.y < top + height;
        let mut seen = self.zen.stand.iter().filter(|(_, place)| seen(place));
        let first = seen.clone().next();
        seen.find(|(id, _)| Some(id) == active.as_ref())
            .or(first)
            .map(|(id, _)| id.clone())
    }

    pub(super) fn zen_reveal(&mut self, height: f32, whole: f32) {
        let Some(id) = self.zen.reveal.take() else {
            return;
        };
        let at = self.zen.scrolled();
        if let Some((_, place)) = self.zen.stand.iter().find(|(chat, _)| *chat == id)
            && !place.seen(at, height)
        {
            self.zen
                .scroll_to(place.reveal(at, height, m::gap()).min(whole - height));
        }
    }
}
