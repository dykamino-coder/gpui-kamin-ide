//! Очереди конечных CSS-заданий: FIFO строк и стабильные ключи документа.

use super::capture::{JobCapture, LineCapture};
use super::*;
use crate::layout::fragment::line_admission;
use gpui::{AnyElement, App, PaintScopeId, RasterPaintCtx, RetainedPaint};
use std::collections::{BTreeMap, VecDeque};

pub(super) struct Positioned {
    pub key: PaintKey,
    pub paint: PositionedPaint,
    /// The environment of the box in its place in the tree, shared with its
    /// neighbours, the background under its text included.
    pub context: RasterPaintCtx,
    /// Записи блоков, из вывода которых ушло это задание, и его запись у
    /// них (`capture::jobs`). Почти всегда пусто.
    pub captures: Box<[Rc<LineCapture>]>,
    pub record: Option<Rc<JobCapture>>,
}

/// Элемент шага 8 либо запись его краски прошлого кадра (повтор блока).
pub(super) enum PositionedPaint {
    Element(AnyElement),
    Replay(Rc<JobCapture>),
}

impl Positioned {
    /// Задание собранного элемента вне записей блоков.
    pub fn element(key: PaintKey, child: AnyElement, context: RasterPaintCtx) -> Self {
        Self {
            key,
            paint: PositionedPaint::Element(child),
            context,
            captures: Box::default(),
            record: None,
        }
    }
}

pub(super) struct Inline {
    pub paint: InlinePaint,
    /// Ссылка на окружение, общее с соседями (`gpui::RasterPaintCtx`), и своё размещение:
    /// задание в несколько слов, без копии стеков окна.
    pub context: RasterPaintCtx,
    /// Записи блоков, из вывода которых ушло это задание (`capture`).
    /// Почти всегда пусто: пустой срез не выделяет памяти и на слово уже
    /// вектора, а заданий в кадре стопки тысячи.
    pub captures: Box<[Rc<LineCapture>]>,
}

/// Строки элемента либо их вывод прошлого кадра (повтор записи блока).
/// Вывод — в куче: заданий в кадре стопки тысячи, а повторов среди них мало.
pub(super) enum InlinePaint {
    Element(AnyElement),
    /// The output, how far its block moved since it painted it, and whether
    /// it is clipped by the current mask at any offset (`replay_moved`).
    Replay(Box<(RetainedPaint, gpui::Point<gpui::Pixels>, bool)>),
}

pub(super) struct Frame {
    pub scope: PaintScopeId,
    pub inline: VecDeque<Inline>,
    // Упорядоченный индекс вместо повторного квадратичного поиска minimum.
    // Новые задания во время replay входят в ту же CSS-фазу; одинаковые
    // ключи сохраняют приход. Каждый AnyElement изымается ровно один раз.
    pub positioned: BTreeMap<PaintKey, VecDeque<Positioned>>,
    /// Заданий, принятых кадром: запись блока под ним видит, ушли ли её
    /// задания за её вывод (`capture`).
    pub admitted: u64,
    /// Строковых заданий, собранных сборкой под этим кадром (`PaintCollect`):
    /// очередь берёт место под них одним выделением при первом задании,
    /// а не растёт удвоением (как Blink резервирует список отображения,
    /// `PaintController`).
    pub(crate) inline_capacity: u32,
}

impl Frame {
    pub fn new(scope: PaintScopeId, inline_capacity: u32) -> Self {
        Self {
            scope,
            inline: VecDeque::new(),
            positioned: BTreeMap::new(),
            admitted: 0,
            inline_capacity,
        }
    }

    pub fn push(&mut self, job: Positioned) {
        self.admitted += 1;
        self.positioned.entry(job.key).or_default().push_back(job);
    }

    pub(crate) fn push_inline(&mut self, job: Inline) {
        self.admitted += 1;
        // Место берёт первое собранное задание: повтор записи (`capture::replay`)
        // идёт вместо собранных заданий своего блока, и кадр одних повторов
        // остаётся в пределах их числа.
        if self.inline_capacity != 0 && matches!(job.paint, InlinePaint::Element(_)) {
            let reserve = std::mem::take(&mut self.inline_capacity) as usize;
            self.inline
                .reserve_exact(reserve.saturating_sub(self.inline.len()));
        }
        self.inline.push_back(job);
    }

    pub(super) fn next(&mut self) -> Option<Positioned> {
        let mut entry = self.positioned.first_entry()?;
        let next = entry.get_mut().pop_front();
        if entry.get().is_empty() {
            entry.remove();
        }
        next
    }
}

impl CssPaintPass {
    pub(super) fn drain_inline(&self, depth: usize, window: &mut Window, cx: &mut App) {
        loop {
            let next = self.jobs.pop_inline(depth);
            let Some(Inline {
                paint,
                mut context,
                captures,
            }) = next
            else {
                break;
            };
            // Строки сохраняют glyph/background origin, заливка наследуется
            // от текущего места flush, как и в исходном CSS consumer.
            context.set_fill_transform(window.raster_frame().fill_transform);
            window
                .with_raster_paint_ctx(context, &self.raster, |window| {
                    super::capture::paint_line(&captures, window, |window| match paint {
                        InlinePaint::Element(mut child) => child.paint(window, cx),
                        InlinePaint::Replay(record) => {
                            let (record, offset, clip) = *record;
                            if clip {
                                window.replay_retained_paint_clipped(&record, offset);
                            } else {
                                window.replay_retained_paint_moved(&record, offset);
                            }
                        }
                    });
                })
                .expect("CSS inline job stays in its live GPUI scope");
        }
    }

    pub(super) fn drain(&self, depth: usize, window: &mut Window, cx: &mut App) {
        loop {
            self.drain_inline(depth, window, cx);
            let Some(job) = self.jobs.pop_min(depth) else {
                break;
            };
            let Positioned {
                paint,
                mut context,
                captures,
                record,
                ..
            } = job;
            context.set_fill_transform(window.raster_frame().fill_transform);
            window
                .with_raster_paint_ctx(context, &self.raster, |window| {
                    let slice = line_admission::held(window, None).map(|s| Rc::from([s]));
                    line_admission::within(window, slice, |window| {
                        super::capture::paint_job(paint, &captures, record, window, cx)
                    });
                })
                .expect("CSS positioned job stays in its live GPUI scope");
        }
    }

    /// Слив кадра записи `depth`, чьи позиционированные задания рисуются в сегментах
    /// `late` (`recording::with_late_jobs`); задание, чьи сегменты другие, — на своём месте.
    pub(super) fn drain_late(
        &self,
        depth: usize,
        late: &Rc<[gpui::PaintSegmentSlice]>,
        window: &mut Window,
        cx: &mut App,
    ) {
        loop {
            self.drain_inline(depth, window, cx);
            let Some(job) = self.jobs.pop_min(depth) else {
                break;
            };
            // Вывод в чужих сегментах запись блока не повторит.
            super::capture::job_lost(&job);
            let Positioned {
                paint, mut context, ..
            } = job;
            context.set_fill_transform(window.raster_frame().fill_transform);
            window
                .with_raster_paint_ctx(context, &self.raster, |window| match paint {
                    PositionedPaint::Element(mut child) => {
                        let slices = line_admission::held(window, Some(late))
                            .map_or_else(|| late.clone(), |s| Rc::from([s]));
                        line_admission::within(window, Some(slices), |w| child.paint(w, cx));
                    }
                    // A replayed job keeps the place its record was painted at.
                    paint => super::capture::paint_job(paint, &[], None, window, cx),
                })
                .expect("CSS positioned job stays in its live GPUI scope");
        }
    }

    pub(super) fn finish_atomic(&self, depth: usize, window: &mut Window, cx: &mut App) {
        self.drain_inline(depth, window, cx);
        // Atomic открывается только внутри живого внешнего collector.
        self.jobs.export_atomic(depth);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A frame queues thousands of inline jobs (p02: ~4 700): a job refers to the
    /// environment it shares with its siblings instead of copying it (was ~1.5 KB).
    /// Every collector pair built shares one `Cell<Option<FrameGuard>>`: two words.
    #[test]
    fn a_frame_guard_is_two_words() {
        assert_eq!(size_of::<Option<FrameGuard>>(), 2 * size_of::<usize>());
    }

    #[test]
    fn an_inline_job_is_a_few_words() {
        assert!(size_of::<Inline>() <= 256, "{}", size_of::<Inline>());
        assert!(
            size_of::<RasterPaintCtx>() <= 192,
            "{}",
            size_of::<RasterPaintCtx>()
        );
    }
}
