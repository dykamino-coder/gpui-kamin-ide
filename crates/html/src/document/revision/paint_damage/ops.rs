//! Paint damage taken apart: whether it changes a value, and what is left
//! once another path took that value (`layer_write::decor`).

use super::{PaintDamage, PaintValue};

impl PaintDamage {
    /// The damage changes value `v`.
    pub(crate) fn changes(self, v: PaintValue) -> bool {
        match self {
            Self::Value(bits) | Self::Record(bits) => bits.contains(v) && !v.is_empty(),
            Self::Rebuild => true,
        }
    }

    /// The damage without value `v`, which another path took: a write when
    /// every value left is one the layer writes.
    pub(crate) fn without(self, v: PaintValue) -> Self {
        match self {
            Self::Value(bits) | Self::Record(bits) => {
                let bits = PaintValue(bits.0 & !v.0);
                if bits.layer_writable() {
                    Self::Value(bits)
                } else {
                    Self::Record(bits)
                }
            }
            Self::Rebuild => Self::Rebuild,
        }
    }
}
