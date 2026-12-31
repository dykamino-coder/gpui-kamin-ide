//! A colour the person chose, and the ways to mix and to pick colours.

use serde::{Deserialize, Serialize};

/// Red, green and blue; "#rrggbb" in the settings.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct Tint(pub(crate) [u8; 3]);

impl Tint {
    pub(crate) const fn hex(code: u32) -> Self {
        Self([(code >> 16) as u8, (code >> 8) as u8, code as u8])
    }

    pub(crate) fn rgba(self) -> gpui::Rgba {
        let [r, g, b] = self.0.map(|v| f32::from(v) / 255.0);
        gpui::Rgba { r, g, b, a: 1.0 }
    }

    /// Red, green and blue from 0 to 1.
    pub(super) fn light(self) -> [f32; 3] {
        self.0.map(|v| f32::from(v) / 255.0)
    }
}

impl TryFrom<String> for Tint {
    type Error = String;

    fn try_from(text: String) -> Result<Self, String> {
        (text.strip_prefix('#').filter(|code| code.len() == 6))
            .and_then(|code| u32::from_str_radix(code, 16).ok())
            .map(Self::hex)
            .ok_or_else(|| format!("{text} is not a colour"))
    }
}

impl From<Tint> for String {
    fn from(Tint([r, g, b]): Tint) -> Self {
        format!("#{r:02x}{g:02x}{b:02x}")
    }
}

/// Hue, strength and brightness from 0 to 1: the axes of the field in which a
/// colour is picked. Grey keeps the hue it was picked with.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Hsv(pub(crate) [f32; 3]);

impl From<Tint> for Hsv {
    fn from(tint: Tint) -> Self {
        let [r, g, b] = tint.light();
        let (high, low) = (r.max(g).max(b), r.min(g).min(b));
        let span = high - low;
        let sixth = if span == 0.0 {
            0.0
        } else if high == r {
            ((g - b) / span).rem_euclid(6.0)
        } else if high == g {
            (b - r) / span + 2.0
        } else {
            (r - g) / span + 4.0
        };
        let strength = if high == 0.0 { 0.0 } else { span / high };
        Self([sixth / 6.0, strength, high])
    }
}

impl From<Hsv> for Tint {
    fn from(Hsv([hue, strength, high]): Hsv) -> Self {
        // How far each colour stands from the hue on the ring of six.
        Self([5.0, 3.0, 1.0].map(|start| {
            let at = (start + hue * 6.0) % 6.0;
            let off = at.min(4.0 - at).clamp(0.0, 1.0);
            ((high - high * strength * off) * 255.0).round() as u8
        }))
    }
}

/// `share` of `to` in `from`, in the space of Oklab: the middle of two colours
/// is as bright and as strong as they are, not grey.
pub(super) fn mix(from: [f32; 3], to: [f32; 3], share: f32) -> [f32; 3] {
    let (a, b) = (to_oklab(from), to_oklab(to));
    from_oklab(std::array::from_fn(|i| a[i] + (b[i] - a[i]) * share))
}

fn to_oklab(colour: [f32; 3]) -> [f32; 3] {
    let [r, g, b] = colour.map(|v| {
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    });
    let l = (0.412_221_5 * r + 0.536_332_5 * g + 0.051_446_0 * b).cbrt();
    let m = (0.211_903_5 * r + 0.680_699_5 * g + 0.107_397_0 * b).cbrt();
    let s = (0.088_302_5 * r + 0.281_718_8 * g + 0.629_978_7 * b).cbrt();
    [
        0.210_454_3 * l + 0.793_617_8 * m - 0.004_072_0 * s,
        1.977_998_5 * l - 2.428_592_2 * m + 0.450_593_7 * s,
        0.025_904_0 * l + 0.782_771_8 * m - 0.808_675_8 * s,
    ]
}

fn from_oklab([light, a, b]: [f32; 3]) -> [f32; 3] {
    let l = (light + 0.396_337_8 * a + 0.215_803_8 * b).powi(3);
    let m = (light - 0.105_561_3 * a - 0.063_854_2 * b).powi(3);
    let s = (light - 0.089_484_2 * a - 1.291_485_5 * b).powi(3);
    [
        4.076_741_7 * l - 3.307_711_6 * m + 0.230_969_9 * s,
        -1.268_438 * l + 2.609_757_4 * m - 0.341_319_4 * s,
        -0.004_196_1 * l - 0.703_418_6 * m + 1.707_614_7 * s,
    ]
    .map(|v| {
        let v = v.clamp(0.0, 1.0);
        if v <= 0.003_130_8 {
            v * 12.92
        } else {
            1.055 * v.powf(1.0 / 2.4) - 0.055
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOME: [u32; 7] = [
        0x000000, 0xffffff, 0x808080, 0xff0000, 0x12ab9f, 0x4f7cff, 0xe8a87c,
    ];

    #[test]
    fn a_colour_goes_through_the_settings_and_the_field_unchanged() {
        for tint in SOME.map(Tint::hex) {
            let text = String::from(tint);
            assert_eq!(Tint::try_from(text.clone()), Ok(tint), "{text}");
            assert_eq!(Tint::from(Hsv::from(tint)), tint, "{text}");
        }
        for wrong in ["", "red", "#12", "#12345g", "123456"] {
            assert!(Tint::try_from(wrong.to_string()).is_err(), "{wrong}");
        }
    }

    #[test]
    fn a_mix_begins_and_ends_with_its_colours_and_is_not_grey_between() {
        let (blue, gold) = (Tint::hex(0x2040ff).light(), Tint::hex(0xffc020).light());
        for (share, end) in [(0.0, blue), (1.0, gold)] {
            let got = mix(blue, gold, share);
            let far = (0..3).map(|i| (got[i] - end[i]).abs()).fold(0.0, f32::max);
            assert!(far < 2e-3, "{got:?} {end:?}");
        }
        let [r, g, b] = mix(blue, gold, 0.5);
        assert!(r.max(g).max(b) - r.min(g).min(b) > 0.1, "{r} {g} {b}");
    }
}
