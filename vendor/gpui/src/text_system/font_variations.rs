//! KaminIDE patch: values on the axes of a variable font.

use std::hash::{Hash, Hasher};
use std::sync::Arc;

/// Axis values a [`Font`](crate::Font) asks its variable face for, one per tag.
/// A face without the axis ignores the value; one outside the range of the axis
/// is held at its end. A thin pointer: every run of every line holds a font.
#[derive(Clone, Debug, Default)]
pub struct FontVariations(Option<Arc<Vec<([u8; 4], f32)>>>);

impl FontVariations {
    /// The last value given for a tag counts.
    pub fn new(axes: impl IntoIterator<Item = ([u8; 4], f32)>) -> Self {
        let mut own: Vec<([u8; 4], f32)> = Vec::new();
        for (tag, value) in axes.into_iter().filter(|axis| axis.1.is_finite()) {
            match own.binary_search_by_key(&tag, |axis| axis.0) {
                Ok(at) => own[at].1 = value,
                Err(at) => own.insert(at, (tag, value)),
            }
        }
        Self((!own.is_empty()).then(|| Arc::new(own)))
    }

    /// Whether no axis is named.
    pub fn is_empty(&self) -> bool {
        self.0.is_none()
    }

    /// The axes in the order of their tags.
    pub fn iter(&self) -> impl Iterator<Item = &([u8; 4], f32)> {
        self.0.iter().flat_map(|axes| axes.iter())
    }

    fn bits(&self) -> impl Iterator<Item = ([u8; 4], u32)> {
        self.iter().map(|(tag, value)| (*tag, value.to_bits()))
    }
}

impl PartialEq for FontVariations {
    fn eq(&self, other: &Self) -> bool {
        self.bits().eq(other.bits())
    }
}

impl Eq for FontVariations {}

impl Hash for FontVariations {
    fn hash<H: Hasher>(&self, state: &mut H) {
        for axis in self.bits() {
            axis.hash(state);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_value_of_a_tag_counts_and_the_order_does_not() {
        let a = FontVariations::new([(*b"wght", 400.), (*b"opsz", 14.), (*b"wght", 500.)]);
        let b = FontVariations::new([(*b"opsz", 14.), (*b"wght", 500.)]);
        assert_eq!(a, b);
        assert_eq!(a.iter().count(), 2);
        assert!(FontVariations::new([(*b"wght", f32::NAN)]).is_empty());
        assert_ne!(a, FontVariations::default());
    }
}
