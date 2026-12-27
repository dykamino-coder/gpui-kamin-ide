//! KaminIDE patch: keep the replaced sizing inputs in one byte per style.

use crate::geometry::Size;

/// Natural axes before fallback and the reference box for ratio transfer.
#[derive(Clone, Copy, Default, PartialEq, Debug)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ReplacedSizing(u8);

impl ReplacedSizing {
    pub(super) const NONE: Self = Self(0);
    const REPLACED: u8 = 8;
    const WIDTH: u8 = 1;
    const HEIGHT: u8 = 2;
    const CONTENT_BOX: u8 = 4;

    /// A natural ratio uses the content box even for border-box lengths.
    pub fn new(replaced: bool, [width, height]: [bool; 2], content_box: bool) -> Self {
        if !replaced { return Self::NONE; }
        let mut flags = Self::REPLACED;
        if width { flags |= Self::WIDTH; }
        if height { flags |= Self::HEIGHT; }
        if content_box { flags |= Self::CONTENT_BOX; }
        Self(flags)
    }

    /// Whether layout should measure this box as replaced.
    pub fn is_replaced(self) -> bool {
        self.0 & Self::REPLACED != 0
    }

    pub(super) fn axes(self) -> Size<bool> {
        Size { width: self.0 & Self::WIDTH != 0, height: self.0 & Self::HEIGHT != 0 }
    }

    pub(super) fn content_box(self) -> bool {
        self.0 & Self::CONTENT_BOX != 0
    }
}
