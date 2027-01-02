//! The words on the disc. ClearType needs the colour below them, so they are a
//! picture of the disc itself.

use super::art::Stand;
use super::layer::Layer;
use super::sheet::{Sheet, colour};
use windows::Win32::Graphics::Direct2D::D2D1_DRAW_TEXT_OPTIONS_NONE;
use windows::Win32::Graphics::DirectWrite::*;
use windows::core::{Result, w};

/// The lines of a wait: what it is, and what can be done. Without them the
/// name of the program.
pub(crate) type Said = Option<(&'static str, &'static str)>;

pub(crate) struct Writer {
    factory: IDWriteFactory5,
    loader: IDWriteInMemoryFontFileLoader,
    fonts: IDWriteFontCollection1,
}

struct Line {
    layout: IDWriteTextLayout,
    high: f32,
    colour: [f32; 3],
}

impl Writer {
    pub(crate) fn new(font: &'static [u8]) -> Result<Self> {
        // SAFETY: plain calls. DirectWrite copies the font, which has no owner.
        unsafe {
            let factory: IDWriteFactory5 = DWriteCreateFactory(DWRITE_FACTORY_TYPE_ISOLATED)?;
            let loader = factory.CreateInMemoryFontFileLoader()?;
            factory.RegisterFontFileLoader(&loader)?;
            let file = loader.CreateInMemoryFontFileReference(
                &factory,
                font.as_ptr().cast(),
                font.len() as u32,
                None,
            )?;
            let set = factory.CreateFontSetBuilder()?;
            set.AddFontFile(&file)?;
            let fonts = factory.CreateFontCollectionFromFontSet(&set.CreateFontSet()?)?;
            Ok(Self {
                factory,
                loader,
                fonts,
            })
        }
    }

    fn line(&self, text: &str, size: f32, bold: bool, wide: f32, colour: [f32; 3]) -> Result<Line> {
        let text: Vec<u16> = text.encode_utf16().collect();
        let weight = if bold {
            DWRITE_FONT_WEIGHT_SEMI_BOLD
        } else {
            DWRITE_FONT_WEIGHT_NORMAL
        };
        // SAFETY: plain calls on live objects; the metrics are a local.
        unsafe {
            let format = self.factory.CreateTextFormat(
                w!("Geist"),
                &self.fonts,
                weight,
                DWRITE_FONT_STYLE_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                size,
                w!("en"),
            )?;
            format.SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER)?;
            let layout = (self.factory).CreateTextLayout(&text, &format, wide, f32::MAX)?;
            let mut metrics = DWRITE_TEXT_METRICS::default();
            layout.GetMetrics(&mut metrics)?;
            Ok(Line {
                layout,
                high: metrics.height.ceil(),
                colour,
            })
        }
    }

    /// The words, and where the middle of the sign is above them and how high it is.
    pub(crate) fn picture(&self, stand: Stand, said: Said) -> Result<(Layer, (f32, f32))> {
        let radius = stand.radius();
        // Within the part of the disc that has one colour.
        let part = if said.is_some() {
            (1.32, 0.86)
        } else {
            (1.1, 0.76)
        };
        let (w, h) = ((part.0 * radius) as i32, (part.1 * radius) as i32);
        let (ink, detail) = stand.inks();
        let mut share = 1.0;
        let (sign, lines, top) = loop {
            let size = |of: f32, least: f32, most: f32| {
                share * (of * radius).clamp(least * stand.scale, most * stand.scale)
            };
            let wide = w as f32;
            let (sign, lines) = match said {
                None => (
                    0.36 * radius,
                    vec![self.line("KaminADE", 0.145 * radius, false, wide, ink)?],
                ),
                Some((what, then)) => (
                    size(0.27, 24.0, 64.0),
                    vec![
                        self.line(what, size(0.1, 14.0, 18.0), true, wide, ink)?,
                        self.line(then, size(0.084, 12.0, 15.0), false, wide, detail)?,
                    ],
                ),
            };
            let words: f32 = lines.iter().map(|line| line.high).sum();
            let all = sign + GAP * radius + words + (lines.len() - 1) as f32 * NEXT * radius;
            if all <= h as f32 || share < 0.6 {
                break (sign, lines, ((h as f32 - all) / 2.0).round());
            }
            share *= 0.94;
        };
        let sheet = Sheet::new(w, h)?;
        let mut at = (top + sign + GAP * radius).round();
        sheet.draw(stand.disc(), |target| {
            for line in &lines {
                // SAFETY: between the beginning and the end of a drawing.
                unsafe {
                    let brush = target.CreateSolidColorBrush(&colour(line.colour), None)?;
                    target.DrawTextLayout(
                        windows_numerics::Vector2 { X: 0.0, Y: at },
                        &line.layout,
                        &brush,
                        D2D1_DRAW_TEXT_OPTIONS_NONE,
                    );
                }
                at += line.high + (NEXT * radius).round();
            }
            Ok(())
        })?;
        let middle = top + sign / 2.0 - h as f32 / 2.0;
        Ok((
            Layer::whole((w as u32, h as u32), sheet.pixels()),
            (middle, sign),
        ))
    }
}

/// Below the sign, and between two lines, in radiuses.
const GAP: f32 = 0.09;
const NEXT: f32 = 0.04;

impl Drop for Writer {
    fn drop(&mut self) {
        // SAFETY: registered by `new`.
        let _ = unsafe { self.factory.UnregisterFontFileLoader(&self.loader) };
    }
}
