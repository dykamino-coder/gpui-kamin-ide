//! Допуск строки в записи главной копии разрезанного ребёнка стопки. Строка неделима
//! (css-break-3 §4.4), и строка, начатая в куске и перешедшая его конец (строка выше
//! фрагментаинера или ряда вложенного многоколоночника, чей конец — внешний разрез),
//! рисуется только в куске своего начала: его срезом, продолженным вниз до конца строки
//! и вылета, — как монолит-блок (`fragment::replay::admission`). Blink: строка переполняет
//! фрагментаинер своего начала и в следующий не переходит. Атомы строки идут с ней.

use crate::layout::fragment::paginate::watch::Watched;
use crate::tolerance::COORD_EPS;
use gpui::{Bounds, PaintSegmentSlice, Pixels, Window, point};
use std::cell::RefCell;
use std::rc::Rc;

/// Куски записи: срез и фрагмент по блочной оси (координаты источника — окна записи), и
/// расширения масок воспроизведения, найденные при краске строк.
pub(crate) struct Lines {
    pieces: Rc<[(PaintSegmentSlice, (f32, f32))]>,
    watched: Option<Rc<Watched>>,
    spill: Pixels,
    extra: RefCell<Vec<(u64, Bounds<Pixels>)>>,
}

/// The piece holding the line being painted and its slice, continued to the
/// end of the line. A box of the line that leaves it for the queue of its
/// stacking context stays in that piece (`held`).
struct Held {
    piece: usize,
    slice: PaintSegmentSlice,
}

impl Lines {
    pub(crate) fn new(
        pieces: Rc<[(PaintSegmentSlice, (f32, f32))]>,
        watched: Option<Rc<Watched>>,
        spill: Pixels,
    ) -> Rc<Self> {
        Rc::new(Self {
            pieces,
            watched,
            spill,
            extra: RefCell::default(),
        })
    }

    /// Маски кусков (номер сегмента, границы в координатах окна), продлённые строками.
    pub(crate) fn take_extra(&self) -> Vec<(u64, Bounds<Pixels>)> {
        self.extra.take()
    }

    /// Срез куска начала строки `[top, bottom)` выше фрагмента этого куска, перешедшей его
    /// конец, продлённый вниз. Обычная строка у разреза не допускается: её место решила
    /// раскладка куска. Внутри допущенного узла (монолит, окно элемента) действует его срез.
    fn admit(&self, top: f32, bottom: f32) -> Option<Held> {
        if (self.watched.as_ref()).is_some_and(|w| w.current_admitted().is_some()) {
            return None;
        }
        let piece = self.pieces.iter().position(|(_, (from, end))| {
            (from - COORD_EPS..end - COORD_EPS).contains(&top)
                && bottom > end + COORD_EPS
                && bottom - top > end - from + COORD_EPS
        })?;
        let s = &self.pieces[piece].0;
        let clip = s.source_clip;
        let source_clip = Bounds::from_corners(
            clip.origin,
            point(clip.right(), Pixels::from(bottom) + self.spill),
        );
        let slice = PaintSegmentSlice {
            placement: s.placement,
            source_clip,
        };
        self.extend(slice);
        Some(Held { piece, slice })
    }

    /// Extend the mask of a cut's segment up to the cut itself.
    fn extend(&self, slice: PaintSegmentSlice) {
        let delta = slice.placement.destination - slice.placement.source;
        let placed = Bounds::new(slice.source_clip.origin + delta, slice.source_clip.size);
        self.extra.borrow_mut().push((slice.placement.id.0, placed));
    }
}

/// The slice for a queued box that left a line held by one piece: that of the
/// line, or in the segment of `late` for the same piece.
pub(crate) fn held(
    window: &Window,
    late: Option<&[PaintSegmentSlice]>,
) -> Option<PaintSegmentSlice> {
    let held = window.render_context::<Held>()?;
    let lines = window.render_context::<Lines>()?;
    let Some(late) = late else {
        return Some(held.slice);
    };
    let slice = PaintSegmentSlice {
        placement: late.get(held.piece)?.placement,
        source_clip: held.slice.source_clip,
    };
    lines.extend(slice);
    Some(slice)
}

/// Запись `record` главной копии, чьи строки допускаются по кускам `lines`.
pub(crate) fn with<R>(
    lines: Rc<Lines>,
    window: &mut Window,
    record: impl FnOnce(&mut Window) -> R,
) -> R {
    window.with_render_context(Some(lines), record)
}

/// Вложенная запись (свои сегменты): строки внутри неё куски внешней записи не видят.
pub(crate) fn outside<R>(window: &mut Window, f: impl FnOnce(&mut Window) -> R) -> R {
    window.with_render_context::<Lines, R>(None, f)
}

/// Краска строки `[top, bottom)` (координаты окна): в записи главной копии строка,
/// перешедшая конец куска своего начала, рисуется только в нём.
pub(crate) fn paint<R>(
    window: &mut Window,
    (top, bottom): (Pixels, Pixels),
    paint: impl FnOnce(&mut Window) -> R,
) -> R {
    let held = (window.render_context::<Lines>())
        .and_then(|lines| lines.admit(f32::from(top), f32::from(bottom)));
    let Some(held) = held else {
        return paint(window);
    };
    let slice = held.slice;
    window.with_render_context(Some(Rc::new(held)), |window| {
        within(window, Some(Rc::from([slice])), paint)
    })
}

/// `paint` in the cuts `slices`; the cuts of another record (or `None`) leave it in place.
pub(crate) fn within<R>(
    window: &mut Window,
    slices: Option<Rc<[PaintSegmentSlice]>>,
    paint: impl FnOnce(&mut Window) -> R,
) -> R {
    let Some(slices) = slices else {
        return paint(window);
    };
    let mut paint = Some(paint);
    match window.with_paint_segment_slices(slices, |w| (paint.take().expect("sliced paint"))(w)) {
        Ok(result) => result,
        Err(_) => (paint.take().expect("unpainted slice"))(window),
    }
}
