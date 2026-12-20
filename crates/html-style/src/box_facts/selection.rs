//! Selection and cursor context reuse the former one-byte `no_select` field.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(transparent)]
pub struct SelectionFlags(u8);

impl SelectionFlags {
    /// Keep a folded parent's context separate from the child's resolved bits.
    pub fn set_unwrapped_parent(&mut self, parent: Self) {
        self.0 = (self.0 & 15) | ((parent.0 & 12) << 3) | 16;
    }

    pub fn unwrapped_parent(self) -> Option<Self> {
        (self.0 & 16 != 0).then_some(Self((self.0 >> 3) & 12))
    }

    pub fn no_select(self) -> Option<bool> {
        match self.0 & 3 {
            1 => Some(false),
            2 => Some(true),
            _ => None,
        }
    }

    pub fn set_no_select(&mut self, value: Option<bool>) {
        self.0 = (self.0 & !3) | value.map_or(0, |value| 1 + u8::from(value));
    }

    pub fn editable(self) -> bool {
        self.0 & 4 != 0
    }

    pub fn set_editable(&mut self, value: bool) {
        self.0 = (self.0 & !4) | (u8::from(value) << 2);
    }

    pub fn control(self) -> bool {
        self.0 & 8 != 0
    }

    pub fn set_control(&mut self, value: bool) {
        self.0 = (self.0 & !8) | (u8::from(value) << 3);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursor_context_and_selection_share_one_byte_without_aliasing() {
        assert_eq!(size_of::<SelectionFlags>(), size_of::<Option<bool>>());
        for no_select in [None, Some(false), Some(true)] {
            for editable in [false, true] {
                for control in [false, true] {
                    let mut flags = SelectionFlags::default();
                    flags.set_no_select(no_select);
                    flags.set_editable(editable);
                    flags.set_control(control);
                    assert_eq!(
                        (flags.no_select(), flags.editable(), flags.control()),
                        (no_select, editable, control)
                    );
                    flags.set_no_select(None);
                    assert_eq!((flags.editable(), flags.control()), (editable, control));
                }
            }
        }
    }

    #[test]
    fn unwrapped_parent_seeds_cursor_without_changing_selection() {
        let mut parent = SelectionFlags::default();
        parent.set_editable(true);
        parent.set_control(true);
        let mut child = SelectionFlags::default();
        child.set_no_select(Some(false));
        child.set_unwrapped_parent(parent);
        assert_eq!(child.no_select(), Some(false));
        assert!(!child.editable());
        assert!(!child.control());
        assert_eq!(child.unwrapped_parent(), Some(parent));
        assert_eq!(parent.unwrapped_parent(), None);
        child.set_editable(true);
        child.set_control(true);
        child.set_unwrapped_parent(SelectionFlags::default());
        assert!(child.editable());
        assert!(child.control());
        assert_eq!(child.unwrapped_parent(), Some(SelectionFlags::default()));
    }
}
