//! Цвета терминала: палитра темы, 256 цветов, читаемость на фоне.

use alacritty_terminal::term::color::Colors;
use alacritty_terminal::vte::ansi::{Color, NamedColor, Rgb};

/// ANSI 16 — палитры терминала VS Code для тёмного и светлого фона.
const ANSI_DARK: [u32; 16] = [
    0x000000ff, 0xcd3131ff, 0x0dbc79ff, 0xe5e510ff, 0x2472c8ff, 0xbc3fbcff, 0x11a8cdff, 0xe5e5e5ff,
    0x666666ff, 0xf14c4cff, 0x23d18bff, 0xf5f543ff, 0x3b8eeaff, 0xd670d6ff, 0x29b8dbff, 0xffffffff,
];
const ANSI_LIGHT: [u32; 16] = [
    0x000000ff, 0xcd3131ff, 0x107c10ff, 0x949800ff, 0x0451a5ff, 0xbc05bcff, 0x0598bcff, 0x555555ff,
    0x666666ff, 0xcd3131ff, 0x14ce14ff, 0xb5ba00ff, 0x0451a5ff, 0xbc05bcff, 0x0598bcff, 0xa5a5a5ff,
];

/// Наименьший контраст текста с его фоном (WCAG AA, значение VS Code).
const MIN_CONTRAST: f32 = 4.5;

/// Цвета темы, 0xRRGGBBAA.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ink {
    pub fg: u32,
    pub bg: u32,
    pub cursor: u32,
}

impl Ink {
    /// Цвет индекса терминала (0…255 и именованные 256…258).
    pub(crate) fn indexed(&self, i: usize) -> u32 {
        match i {
            0..=15 if luminance(self.bg) > 0.5 => ANSI_LIGHT[i],
            0..=15 => ANSI_DARK[i],
            16..=231 => {
                let v = i as u32 - 16;
                let comp = |x: u32| if x == 0 { 0 } else { 55 + 40 * x };
                pack(comp(v / 36), comp(v / 6 % 6), comp(v % 6))
            }
            232..=255 => {
                let g = 8 + 10 * (i as u32 - 232);
                pack(g, g, g)
            }
            257 => self.bg,
            258 => self.cursor,
            _ => self.fg,
        }
    }

    /// Цвет ячейки; `set` — переопределённые программой (OSC 4/10/11).
    pub(crate) fn resolve(&self, c: Color, set: &Colors) -> u32 {
        let index = match c {
            Color::Spec(rgb) => return from_rgb(rgb),
            Color::Indexed(i) => usize::from(i),
            Color::Named(n) => named_index(n),
        };
        set[index].map_or_else(|| self.indexed(index), from_rgb)
    }
}

/// Тусклые и яркие имена сводятся к основным: тусклость — это флаг ячейки.
fn named_index(n: NamedColor) -> usize {
    match n {
        NamedColor::DimBlack => 0,
        NamedColor::DimRed => 1,
        NamedColor::DimGreen => 2,
        NamedColor::DimYellow => 3,
        NamedColor::DimBlue => 4,
        NamedColor::DimMagenta => 5,
        NamedColor::DimCyan => 6,
        NamedColor::DimWhite => 7,
        NamedColor::BrightForeground | NamedColor::DimForeground => NamedColor::Foreground as usize,
        other => other as usize,
    }
}

fn pack(r: u32, g: u32, b: u32) -> u32 {
    (r << 24) | (g << 16) | (b << 8) | 0xff
}

fn channels(c: u32) -> [f32; 3] {
    [24, 16, 8].map(|shift| ((c >> shift) & 0xff) as f32)
}

fn from_rgb(rgb: Rgb) -> u32 {
    pack(rgb.r.into(), rgb.g.into(), rgb.b.into())
}

pub(crate) fn to_rgb(c: u32) -> Rgb {
    let [r, g, b] = channels(c).map(|v| v as u8);
    Rgb { r, g, b }
}

/// Доля `t` пути от `a` к `b`.
pub(crate) fn mix(a: u32, b: u32, t: f32) -> u32 {
    let (a, b) = (channels(a), channels(b));
    let [r, g, b] = [0, 1, 2].map(|i| (a[i] + (b[i] - a[i]) * t).round() as u32);
    pack(r, g, b)
}

fn luminance(c: u32) -> f32 {
    let [r, g, b] = channels(c).map(|v| {
        let v = v / 255.0;
        if v <= 0.040_45 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    });
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

fn contrast(a: u32, b: u32) -> f32 {
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

/// Цвет текста, который видно на фоне: недостающий контраст добирается к
/// белому на тёмном и к чёрному на светлом.
pub(crate) fn readable(fg: u32, bg: u32) -> u32 {
    if contrast(fg, bg) >= MIN_CONTRAST {
        return fg;
    }
    let (white, black) = (pack(255, 255, 255), pack(0, 0, 0));
    let target = if contrast(white, bg) >= contrast(black, bg) {
        white
    } else {
        black
    };
    (1..10)
        .map(|step| mix(fg, target, step as f32 / 10.0))
        .find(|c| contrast(*c, bg) >= MIN_CONTRAST)
        .unwrap_or(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DARK: Ink = Ink {
        fg: 0xe0e0e0ff,
        bg: 0x0d1117ff,
        cursor: 0xff8800ff,
    };
    const LIGHT: Ink = Ink {
        fg: 0x202020ff,
        bg: 0xffffffff,
        cursor: 0xff8800ff,
    };

    #[test]
    fn palette_follows_the_background_and_program_overrides() {
        let none = Colors::default();
        let yellow = Color::Named(NamedColor::Yellow);
        assert_eq!(DARK.resolve(yellow, &none), 0xe5e510ff);
        assert_eq!(LIGHT.resolve(yellow, &none), 0x949800ff);
        assert_eq!(DARK.resolve(Color::Indexed(196), &none), 0xff0000ff);
        assert_eq!(DARK.resolve(Color::Indexed(255), &none), 0xeeeeeeff);
        let mut set = Colors::default();
        set[NamedColor::Foreground] = Some(Rgb { r: 1, g: 2, b: 3 });
        let fg = Color::Named(NamedColor::Foreground);
        assert_eq!(DARK.resolve(fg, &set), 0x010203ff);
        assert_eq!(DARK.resolve(fg, &none), DARK.fg);
    }

    #[test]
    fn unreadable_text_is_moved_away_from_its_background() {
        assert_eq!(readable(DARK.fg, DARK.bg), DARK.fg);
        assert!(contrast(readable(0x000000ff, DARK.bg), DARK.bg) >= MIN_CONTRAST);
        assert!(contrast(readable(0xf5f543ff, LIGHT.bg), LIGHT.bg) >= MIN_CONTRAST);
    }
}
