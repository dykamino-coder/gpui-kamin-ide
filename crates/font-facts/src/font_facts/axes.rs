//! Axes of a variable web font and the values a request gives them
//! (css-fonts-4 section 7.2, applying `font-variation-settings` and
//! `font-optical-sizing`).

use super::matching::Face;
use super::{FontRequest, FontStyle};

/// A named value on a design axis, the tag as in the font.
pub type AxisValue = ([u8; 4], f32);

/// One axis of the `fvar` table.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Axis {
    pub tag: [u8; 4],
    pub min: f32,
    pub default: f32,
    pub max: f32,
}

/// The slant `font-style: italic` asks a `slnt` axis for, in degrees.
const ITALIC_SLANT: f32 = 14.0;
/// Optical sizes closer than this share one instance: an animated font size
/// would otherwise leave an instance of the face for each of its frames.
const OPTICAL_STEP: f32 = 0.125;

pub fn axis(axes: &[Axis], tag: [u8; 4]) -> Option<&Axis> {
    axes.iter().find(|axis| axis.tag == tag)
}

/// The axis values of `face` for `request`, a later value of a tag over an
/// earlier one: weight, width and slope inside the ranges of the descriptors,
/// then the optical size, then what the author names.
pub fn values(face: &Face, request: &FontRequest<'_>) -> Vec<AxisValue> {
    let mut out = Vec::new();
    let mut set = |tag: &[u8; 4], value: f32| {
        if let Some(axis) = axis(&face.axes, *tag) {
            out.push((*tag, value.clamp(axis.min, axis.max)));
        }
    };
    let within = |value: f32, range: (f32, f32)| value.clamp(range.0, range.1);
    set(b"wght", within(request.weight, face.weight));
    set(b"wdth", within(request.width, face.width));
    let slope = match request.style {
        FontStyle::Normal => 0.0,
        FontStyle::Italic => ITALIC_SLANT,
        FontStyle::Oblique(angle) => angle,
    };
    // OpenType counts the slant against CSS: a right slant is negative.
    let slope = if face.auto_slant {
        slope
    } else {
        within(slope, face.angle)
    };
    set(b"slnt", -slope);
    if let Some(size) = request.optical_size {
        set(b"opsz", (size / OPTICAL_STEP).round() * OPTICAL_STEP);
    } else if let Some(own) = axis(&face.axes, *b"opsz") {
        set(b"opsz", own.default);
    }
    for (tag, value) in request.variations {
        set(tag, *value);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn face() -> Face {
        let axis = |tag: &[u8; 4], min, default, max| Axis {
            tag: *tag,
            min,
            default,
            max,
        };
        Face {
            width: (100.0, 100.0),
            weight: (100.0, 900.0),
            slope: 0,
            angle: (0.0, 0.0),
            family: "file".into(),
            adjust: 1.0,
            features: Vec::new(),
            ranges: Vec::new(),
            axes: [
                axis(b"opsz", 14.0, 14.0, 32.0),
                axis(b"slnt", -10.0, 0.0, 0.0),
                axis(b"wght", 100.0, 400.0, 900.0),
            ]
            .into(),
            auto_slant: true,
        }
    }

    fn value(face: &Face, request: &FontRequest<'_>, tag: &[u8; 4]) -> Option<f32> {
        let values = values(face, request);
        values.iter().rev().find(|v| v.0 == *tag).map(|v| v.1)
    }

    #[test]
    fn a_request_reaches_every_axis_the_font_has() {
        let request = FontRequest {
            weight: 550.0,
            style: FontStyle::Italic,
            optical_size: Some(20.03),
            ..FontRequest::new("web", 20.0)
        };
        let face = face();
        assert_eq!(value(&face, &request, b"wght"), Some(550.0));
        assert_eq!(value(&face, &request, b"slnt"), Some(-10.0));
        assert_eq!(value(&face, &request, b"opsz"), Some(20.0));
        assert_eq!(value(&face, &request, b"wdth"), None);
    }

    #[test]
    fn a_descriptor_range_limits_the_request() {
        let mut face = face();
        face.weight = (400.0, 500.0);
        face.auto_slant = false;
        let request = FontRequest {
            weight: 800.0,
            style: FontStyle::Italic,
            ..FontRequest::new("web", 20.0)
        };
        assert_eq!(value(&face, &request, b"wght"), Some(500.0));
        assert_eq!(value(&face, &request, b"slnt"), Some(0.0));
        // `font-optical-sizing: none`: the size of the font's own drawing.
        assert_eq!(value(&face, &request, b"opsz"), Some(14.0));
    }

    #[test]
    fn the_named_values_come_last() {
        let request = FontRequest {
            optical_size: Some(20.0),
            variations: &[(*b"opsz", 90.0), (*b"wght", 1.0), (*b"XXXX", 1.0)],
            ..FontRequest::new("web", 20.0)
        };
        let face = face();
        assert_eq!(value(&face, &request, b"opsz"), Some(32.0));
        assert_eq!(value(&face, &request, b"wght"), Some(100.0));
        assert_eq!(value(&face, &request, b"XXXX"), None);
    }
}
