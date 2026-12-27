//! A box below the flow of a context around the stack, in a child whose main
//! copy is recorded: a record of its own by the same pieces, placed in each
//! before the stack paints (`coordinator::below::copy`).

use super::{Replayed, Routes, late_segments, paint_segment};
use crate::paint::coordinator::below::copy::Content;
use gpui::{App, Bounds, ContentMask, Pixels, Window};

impl Routes {
    /// Record `content` and hand each segment of the record with its mask (in
    /// the coordinates of the record) to `place`, the late ones last.
    pub(crate) fn paint_placed(
        &self,
        (content, owner, records): (
            Content<'_>,
            Option<&crate::layout::cx::deferred::Deferred>,
            Option<crate::hooks::BareRecords>,
        ),
        window: &mut Window,
        cx: &mut App,
        mut place: impl FnMut(&Replayed, usize, Option<Bounds<Pixels>>, &mut Window),
    ) {
        // A record that failed paints nothing, as the stack's own.
        let Ok(replayed) = self.record((content, owner, records), window, cx) else {
            return;
        };
        for slice in self.slices.iter() {
            let copy = slice.placement.id.0 as usize;
            let delta = slice.placement.destination - slice.placement.source;
            let mask = Bounds::new(slice.source_clip.origin + delta, slice.source_clip.size);
            let mask = (replayed.1.get(&copy)).map_or(mask, |extra| mask.union(extra));
            // A `clone` fragment is whole: no mask cuts it.
            let mask = self.clone_root.is_none().then_some(mask);
            place(&replayed, copy, mask, window);
        }
        for (segment, mask) in late_segments(&replayed.1) {
            place(&replayed, segment, Some(mask), window);
        }
    }

    /// `paint_placed` where the pieces stand in the window as recorded.
    pub(crate) fn paint_in_place(
        &self,
        content: (
            Content<'_>,
            Option<&crate::layout::cx::deferred::Deferred>,
            Option<crate::hooks::BareRecords>,
        ),
        window: &mut Window,
        cx: &mut App,
    ) {
        self.paint_placed(
            content,
            window,
            cx,
            |(records, _), segment, mask, window| {
                let mask = mask.map(|bounds| ContentMask { bounds });
                window.with_content_mask(mask, |window| {
                    let _ = paint_segment(records, segment, window);
                });
            },
        );
    }
}
