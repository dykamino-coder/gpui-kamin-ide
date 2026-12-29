//! States of form controls a pseudo-class reads (selectors-4 section 14).

/// The states of one control, computed once with its element record
/// (`dom::form_state::control`); empty on any other element.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ControlState(u8);

impl ControlState {
    pub const NONE: Self = Self(0);
    pub const ENABLED: Self = Self(1);
    pub const DISABLED: Self = Self(1 << 1);
    pub const REQUIRED: Self = Self(1 << 2);
    pub const OPTIONAL: Self = Self(1 << 3);
    pub const PLACEHOLDER_SHOWN: Self = Self(1 << 4);
    /// The user can change the text of the control now.
    pub const EDITABLE: Self = Self(1 << 5);

    /// Every bit of `other` is set here.
    pub fn contains(self, other: Self) -> bool {
        self.0 & other.0 == other.0
    }

    pub fn union(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    /// The state the pseudo-class `name` reads.
    pub(super) fn of(name: &str) -> Option<Self> {
        Some(match name {
            "enabled" => Self::ENABLED,
            "disabled" => Self::DISABLED,
            "required" => Self::REQUIRED,
            "optional" => Self::OPTIONAL,
            "placeholder-shown" => Self::PLACEHOLDER_SHOWN,
            _ => return None,
        })
    }
}
