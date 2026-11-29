//! Воспроизведение куска из записи главной копии: сегмент куска — на своём месте, под
//! маской, которую уже поставил вызывающий; сегменты `LATE` после потока всех кусков;
//! prepaint главной копии по тем же кускам.

use super::{Replayed, Routes};
use crate::layout::fragment::replay_pieces::{LATE, ReplayPieces};
use gpui::{
    App, Bounds, PaintPlacement, PaintPlan, PaintRecordError, PaintSegmentId, PaintSegmentRecords,
    Pixels, Window, point, px,
};
use std::collections::HashMap;
use std::rc::Rc;

/// Кусок `copy` из записи главной копии.
pub(crate) fn paint_segment(
    records: &PaintSegmentRecords,
    copy: usize,
    window: &mut Window,
) -> Result<(), PaintRecordError> {
    let Some(record) = records.get(PaintSegmentId(copy as u64)) else {
        return Ok(());
    };
    window.paint_plan(
        &PaintPlan::record(record.clone()),
        PaintPlacement {
            source: point(px(0.), px(0.)),
            destination: point(px(0.), px(0.)),
            clip: window.content_mask().bounds,
        },
    )?;
    Ok(())
}

/// Сегменты `LATE` записи с их масками воспроизведения, по порядку кусков.
pub(crate) fn late_segments(
    masks: &HashMap<usize, Bounds<Pixels>>,
) -> Vec<(usize, Bounds<Pixels>)> {
    let mut late: Vec<_> = (masks.iter())
        .filter(|(segment, _)| **segment as u64 & LATE != 0)
        .map(|(&segment, &bounds)| (segment, bounds))
        .collect();
    late.sort_by_key(|(segment, _)| *segment);
    late
}

/// Продолжения внепоточных корней и отложенные задания из записей главных копий — после
/// потока всех кусков стопки, каждое под областью своего куска (маски — в координатах окна).
pub(crate) fn paint_late(replayed: &HashMap<usize, Option<Option<Replayed>>>, window: &mut Window) {
    let mut kids: Vec<_> = replayed.iter().collect();
    kids.sort_by_key(|(kid, _)| **kid);
    for (records, masks) in kids.into_iter().filter_map(|(_, r)| r.as_ref()?.as_ref()) {
        for (segment, bounds) in late_segments(masks) {
            window.with_content_mask(Some(gpui::ContentMask { bounds }), |window| {
                let _ = paint_segment(records, segment, window);
            });
        }
    }
}

impl Routes {
    pub(crate) fn enter_prepaint<'a, 'env: 'a>(
        &'a self,
        context: &gpui::PrepaintContext<'env>,
    ) -> Result<gpui::PrepaintScope<'a>, PaintRecordError> {
        let pieces = Rc::new(ReplayPieces {
            records: None,
            pieces: self.slots.clone(),
        });
        let scopes = context.with(|window, _| {
            let pieces = crate::paint::continuation::replayed::enter_pieces(pieces, window);
            let hits = window.enter_prepaint_segments(self.extent, self.routes.clone())?;
            let slices = window.enter_paint_segment_slices(self.slices.clone())?;
            Ok::<_, PaintRecordError>((slices, hits, pieces))
        })?;
        self.admit(true);
        Ok(context.scope(
            |_, _| scopes,
            move |_, _, scopes| {
                self.admit(false);
                drop(scopes);
            },
        ))
    }

    /// Prepaint главной копии: её hitboxes стоят в каждом куске под его срезом.
    pub(crate) fn prepaint(
        &self,
        window: &mut Window,
        cx: &mut App,
        prepaint: impl FnOnce(&mut Window, &mut App),
    ) -> Result<(), PaintRecordError> {
        let slices = self.slices.clone();
        let slots = Rc::new(ReplayPieces {
            records: None,
            pieces: self.slots.clone(),
        });
        self.admit(true);
        let done = crate::hooks::with_replay_pieces(slots, window, |window| {
            window.with_prepaint_segments(self.extent, self.routes.clone(), cx, |window, cx| {
                window.with_paint_segment_slices(slices, |window| prepaint(window, cx))
            })
        });
        self.admit(false);
        done?
    }
}
