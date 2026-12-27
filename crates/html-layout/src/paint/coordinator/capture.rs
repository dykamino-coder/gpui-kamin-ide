//! Краска блока, отложенная за его вывод. Строки блока рисуются на шаге 7
//! CSS 2.1 Appendix E — в конце кадра стопки, после фонов всех блоков потока,
//! — и вывод краски одного блока их не содержит. Запись блока снимает вывод
//! этих заданий отдельно, а повтор ставит его в ту же очередь строк кадра на
//! место исходных заданий. Позиционированные задания (шаг 8), ушедшие в
//! собиратель контекста, снимаются по одному и возвращаются туда же (`jobs`).

mod jobs;

pub(crate) use jobs::JobCapture;
pub(super) use jobs::{claim as claim_job, lost as job_lost, paint as paint_job, paint_below};

use super::below::Left;
use super::*;
use gpui::RetainedPaint;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};

/// Отложенная краска одного блока в одном кадре.
pub struct LineCapture {
    /// Внешняя запись: задание, ушедшее и за её вывод, снимает и она.
    parent: Option<Rc<LineCapture>>,
    /// Кадров прохода при начале краски блока: задание кадра ниже уходит.
    base: usize,
    /// Краска блока идёт: задание, ушедшее позже, — краска другого места.
    open: Cell<bool>,
    claimed: Cell<u64>,
    pending: Cell<u64>,
    lost: Cell<bool>,
    lines: RefCell<Vec<RetainedPaint>>,
    /// Позиционированные задания блока в порядке прихода (`jobs`).
    jobs: RefCell<Vec<Rc<JobCapture>>>,
    /// Paint that the line jobs of the block put off themselves: atoms of the
    /// line with a stack level of their own.
    nested: RefCell<Vec<Rc<LineCapture>>>,
    /// The boxes the block left below the flow of its context in prepaint.
    below: RefCell<Option<Rc<Left>>>,
    /// Вложенность: 0 — запись блока, выше — запись отложенного заданием.
    level: u8,
}

impl LineCapture {
    fn new(parent: Option<Rc<LineCapture>>, base: usize, level: u8) -> Self {
        Self {
            parent,
            base,
            open: Cell::new(true),
            claimed: Cell::new(0),
            pending: Cell::new(0),
            lost: Cell::new(false),
            lines: RefCell::default(),
            jobs: RefCell::default(),
            nested: RefCell::default(),
            below: RefCell::default(),
            level,
        }
    }

    /// Вся отложенная краска блока нарисована в этом кадре и повторяема.
    #[test_pub]
    pub(crate) fn complete(&self) -> bool {
        !self.lost.get()
            && !self.open.get()
            && self.pending.get() == 0
            && self.jobs.borrow().iter().all(|job| job.complete())
            && self.nested.borrow().iter().all(|nested| nested.complete())
            && self.below.borrow().as_ref().is_none_or(|b| b.complete())
    }

    /// The boxes the block left below the flow while it prepainted.
    pub(crate) fn set_below(&self, left: Option<Rc<Left>>) {
        self.below.replace(left);
    }

    pub(super) fn below(&self) -> Option<Rc<Left>> {
        self.below.borrow().clone()
    }

    /// The block left a box below the flow of its context.
    pub(crate) fn has_below(&self) -> bool {
        self.below.borrow().is_some()
    }

    /// Блок ничего не отложил за свой вывод, и запись полна.
    pub(crate) fn nothing(&self) -> bool {
        self.complete() && self.lines.borrow().is_empty() && self.lines_only()
    }

    /// The block put off nothing but its lines.
    fn lines_only(&self) -> bool {
        self.jobs.borrow().is_empty() && self.nested.borrow().is_empty() && !self.has_below()
    }

    /// Позиционированное задание ушло из вывода блока: его запись.
    fn add_job(&self, job: Rc<JobCapture>) {
        self.jobs.borrow_mut().push(job);
    }

    /// Позиционированное задание блока нарисовано; `replayable` — выводом,
    /// который можно повторить.
    fn job_painted(&self, replayable: bool) {
        self.pending.set(self.pending.get().saturating_sub(1));
        if !replayable {
            self.lost.set(true);
        }
    }

    #[cfg(feature = "engine-test-support")]
    #[test_pub]
    pub(crate) fn line_count(&self) -> usize {
        self.lines.borrow().len()
    }

    #[cfg(feature = "engine-test-support")]
    #[test_pub]
    pub(crate) fn job_count(&self) -> usize {
        self.jobs.borrow().len()
    }

    /// The job of the block's lines was painted by the draw `range` and deferred `nested`.
    fn painted(&self, range: RetainedPaint, nested: Option<&Rc<LineCapture>>) {
        self.pending.set(self.pending.get().saturating_sub(1));
        if !range.replayable() {
            self.lost.set(true);
        }
        if let Some(nested) = nested {
            self.nested.borrow_mut().push(nested.clone());
        }
        // Задания строк блока рисуются подряд в конце кадра стопки: их вывод
        // обычно — один непрерывный диапазон, и повтор берёт его целиком.
        let mut lines = self.lines.borrow_mut();
        if lines.last_mut().is_some_and(|last| last.append(&range)) {
            return;
        }
        if lines.capacity() == 0 {
            lines.reserve_exact(1);
        }
        lines.push(range);
    }
}

/// Записи блоков, из вывода которых уходит задание строк, принимаемое сейчас
/// в последний кадр `pass`.
pub(super) fn claim(window: &Window, pass: &CssPaintPass) -> Box<[Rc<LineCapture>]> {
    let target = pass.jobs.depth().saturating_sub(1);
    let open = window.render_context::<LineCapture>();
    let chain = || {
        std::iter::successors(open.clone(), |deferred| deferred.parent.clone())
            .filter(|deferred| target < deferred.base)
    };
    // Сколько записей заберут задание — столько места, без роста и сжатия.
    let mut claims = Vec::with_capacity(chain().filter(|d| d.open.get()).count());
    for deferred in chain() {
        if deferred.open.get() {
            deferred.claimed.set(deferred.claimed.get() + 1);
            deferred.pending.set(deferred.pending.get() + 1);
            claims.push(deferred);
        } else {
            deferred.lost.set(true);
        }
    }
    claims.into_boxed_slice()
}

/// Краска блока `f` и её отложенная часть. Задание, ушедшее за вывод `f`
/// мимо очередей кадра, делает запись неполной.
pub fn capture<R>(window: &mut Window, f: impl FnOnce(&mut Window) -> R) -> (R, Rc<LineCapture>) {
    let parent = window.render_context::<LineCapture>();
    capture_in(window, parent, 0, f)
}

/// `capture` под внешней записью `parent` на вложенности `level`.
fn capture_in<R>(
    window: &mut Window,
    parent: Option<Rc<LineCapture>>,
    level: u8,
    f: impl FnOnce(&mut Window) -> R,
) -> (R, Rc<LineCapture>) {
    let pass = current(window);
    let base = pass.as_ref().map_or(0, |pass| pass.jobs.depth());
    let before = pass.as_ref().map(|pass| pass.jobs.admitted_below(base));
    let deferred = Rc::new(LineCapture::new(parent, base, level));
    let result = window.with_render_context(Some(deferred.clone()), f);
    deferred.open.set(false);
    if let (Some(pass), Some(before)) = (pass, before)
        && pass.jobs.admitted_below(base) != before + deferred.claimed.get()
    {
        deferred.lost.set(true);
    }
    (result, deferred)
}

/// Повтор отложенной краски `record` полной записи прошлого кадра: её строки
/// и позиционированные задания встают в очереди открытого кадра, вне него
/// painted in place. The answer is the same paint of this frame. A block that lies
/// `offset` from where it painted moves its lines with it. A record with positioned jobs does not move (they keep the
/// window positions of their stacking context).
pub(crate) fn replay_moved(
    window: &mut Window,
    record: &LineCapture,
    offset: gpui::Point<gpui::Pixels>,
    clip: bool,
) -> Rc<LineCapture> {
    debug_assert!(record.complete(), "incomplete deferred paint record");
    debug_assert!(
        offset == gpui::Point::default() || record.lines_only(),
        "a moved replay with positioned jobs"
    );
    capture(window, |window| jobs::readmit(window, record, offset, clip)).1
}

/// The deferred paint of `record` moves with its block (`replay_moved`).
#[test_pub]
pub(crate) fn movable(record: &LineCapture) -> bool {
    record.lines_only()
}

/// Paint `f`, a line job of the blocks that `owners` record: its output, and
/// the positioned jobs of its atoms, which leave it for the queue of the frame.
pub(super) fn paint_line(
    owners: &[Rc<LineCapture>],
    window: &mut Window,
    f: impl FnOnce(&mut Window),
) {
    let record = |window: &mut Window| window.record_retained_paint(f).1;
    if owners.is_empty() {
        record(window);
        return;
    }
    let level = owners.iter().map(|owner| owner.level).max().unwrap_or(0) + 1;
    let (range, nested) = capture_in(window, None, level, record);
    let nested = (!nested.nothing()).then_some(nested);
    for owner in owners {
        owner.painted(range.clone(), nested.as_ref());
    }
}
