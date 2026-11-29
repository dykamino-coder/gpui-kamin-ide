//! Измеренные зависимости пробы: транзакция публикует распорки только при commit.

use super::{lines::Lines, serial::Serial};
use crate::layout::fragment::{
    flow::blocks::MeasuredBreaks,
    push::Growth,
    types::{Kid, StackAxis, StackChild},
};
use gpui::Window;

#[test_pub]
pub(super) enum Model {
    Lines(Box<Lines>),
    Serial(Serial),
}

impl Model {
    #[test_pub]
    pub(super) fn measure(c: &StackChild, axis: StackAxis, window: &mut Window) -> Option<Self> {
        Lines::measure(c, axis, window)
            .map(Box::new)
            .map(Self::Lines)
            .or_else(|| Serial::measure(c, axis, window).map(Self::Serial))
    }

    pub(super) fn reset(&mut self) {
        match self {
            Self::Lines(l) => l.reset(),
            Self::Serial(s) => s.reset(),
        }
    }

    #[test_pub]
    pub(super) fn state(&self) -> Vec<u32> {
        match self {
            Self::Lines(l) => l.extra.iter().map(|v| v.to_bits()).collect(),
            Self::Serial(s) => s.state(),
        }
    }

    #[test_pub]
    pub(super) fn accepts(&self, grows: &[Growth]) -> bool {
        match self {
            Self::Lines(l) => l.accepts(grows),
            Self::Serial(s) => s.accepts(grows),
        }
    }

    pub(super) fn grow(&mut self, child: &mut StackChild, base: &Kid, grows: Vec<Growth>) {
        match self {
            Self::Lines(l) => l.grow(child, base, grows),
            Self::Serial(s) => s.grow(child, base, grows),
        }
    }

    pub(super) fn commit(&self, child: &StackChild) -> bool {
        match self {
            Self::Lines(l) => l.commit(),
            Self::Serial(s) => s.commit(child),
        }
    }

    #[cfg_attr(all(test, not(feature = "engine-test-support")), expect(dead_code, reason = "only the facade tests use it"))]
    #[cfg(any(test, feature = "engine-test-support"))]
    #[test_pub]
    pub(super) fn uncommitted(&self) -> bool {
        match self {
            Self::Lines(l) => l.pushes.iter().all(|p| p.growth.borrow().is_empty()),
            Self::Serial(s) => s.uncommitted(),
        }
    }
}

pub(super) fn record(child: &mut StackChild, breaks: MeasuredBreaks) {
    child.cuts = breaks.cuts;
    child.forced = breaks.forced;
    child.solid = breaks.solid;
    child.avoid = breaks.avoid;
    child.keep = breaks.keep;
    child.line_keep = breaks.line_keep;
    child.table_rows = breaks.table_rows;
}
