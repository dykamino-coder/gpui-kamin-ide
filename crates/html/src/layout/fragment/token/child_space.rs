//! Child layout axes and percentage bases do not change the fragmentation axis.

use crate::layout::cx::BoxConstraints;
use crate::layout::fragment::token::{Error, Space};
use crate::style::computed::writing_mode::WritingMode;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct LogicalSize {
    pub(crate) inline: Option<f32>,
    pub(crate) block: Option<f32>,
}

impl LogicalSize {
    fn from_physical(wm: WritingMode, size: (Option<f32>, Option<f32>)) -> Self {
        let (inline, block) = if wm.vertical() {
            (size.1, size.0)
        } else {
            size
        };
        Self { inline, block }
    }
}

/// The parent supplies percentage bases, the fragmentainer supplies remaining space.
/// Retaining the original constraints also retains width dependency tracking.
#[derive(Clone, Debug)]
pub(crate) struct ChildSpace {
    pub(crate) wm: WritingMode,
    pub(crate) available: LogicalSize,
    pub(crate) fragmentainer: Space,
    pub(crate) offset: f32,
    parent: BoxConstraints,
}

impl ChildSpace {
    pub(crate) fn new(
        wm: WritingMode,
        available: (Option<f32>, Option<f32>),
        parent: &BoxConstraints,
        fragmentainer: Space,
        offset: f32,
    ) -> Result<Self, Error> {
        if !offset.is_finite()
            || [
                available.0,
                available.1,
                fragmentainer.inline_size,
                fragmentainer.block_size,
            ]
            .into_iter()
            .flatten()
            .any(|v| !v.is_finite() || v < 0.0)
        {
            return Err(Error::InvalidGeometry);
        }
        Ok(Self {
            wm,
            available: LogicalSize::from_physical(wm, available),
            fragmentainer,
            offset,
            parent: parent.clone(),
        })
    }

    pub(crate) fn percentage_inline(&self) -> Option<f32> {
        if self.wm.vertical() {
            self.parent.avail_h
        } else {
            self.parent.cb_width()
        }
    }

    pub(crate) fn percentage_block(&self) -> Option<f32> {
        if self.wm.vertical() {
            self.parent.cb_width()
        } else {
            self.parent.avail_h
        }
    }

    pub(crate) fn parent(&self) -> &BoxConstraints {
        &self.parent
    }

    pub(crate) fn remaining(&self) -> Option<f32> {
        self.fragmentainer
            .block_size
            .map(|size| (size - self.offset).max(0.0))
    }

    /// Fragmentation remains in the root block axis, which can be child inline.
    /// These limits are separate from available layout size and percentage bases.
    pub(crate) fn fragment_available(&self) -> LogicalSize {
        let size = if self.fragmentainer.wm.vertical() {
            (self.remaining(), self.fragmentainer.inline_size)
        } else {
            (self.fragmentainer.inline_size, self.remaining())
        };
        LogicalSize::from_physical(self.wm, size)
    }

    /// Offset in the shared fragmentation axis without replacing percentage bases.
    pub(crate) fn at_offset(&self, offset: f32) -> Result<Self, Error> {
        if !offset.is_finite() {
            return Err(Error::InvalidGeometry);
        }
        Ok(Self {
            offset,
            ..self.clone()
        })
    }
}

#[cfg(test)]
mod tests;
