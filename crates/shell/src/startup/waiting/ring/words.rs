//! The words on the disc. ClearType needs the colour below them, so they are a
//! picture of the disc itself.

use super::art::{Layer, Stand};
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Direct2D::Common::*;
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::Graphics::DirectWrite::*;
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::Graphics::Gdi::*;
use windows::core::{Interface as _, Result, w};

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

fn colour([r, g, b]: [f32; 3]) -> D2D1_COLOR_F {
    D2D1_COLOR_F {
        r: r / 255.0,
        g: g / 255.0,
        b: b / 255.0,
        a: 1.0,
    }
}

/// Pixels that Direct2D can write on without a graphics device.
struct Sheet {
    dc: HDC,
    bitmap: HBITMAP,
    before: HGDIOBJ,
    pixels: *const u8,
    w: i32,
    h: i32,
}

impl Sheet {
    fn new(w: i32, h: i32) -> Result<Self> {
        let kind = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                // Rows from above.
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        // SAFETY: what was made is released on every way out.
        unsafe {
            let dc = CreateCompatibleDC(None);
            if dc.is_invalid() {
                return Err(windows::core::Error::from_thread());
            }
            let mut to = std::ptr::null_mut();
            let bitmap = CreateDIBSection(Some(dc), &kind, DIB_RGB_COLORS, &mut to, None, 0)
                .inspect_err(|_| {
                    let _ = DeleteDC(dc);
                })?;
            Ok(Self {
                dc,
                bitmap,
                before: SelectObject(dc, bitmap.into()),
                pixels: to.cast(),
                w,
                h,
            })
        }
    }

    fn draw(
        &self,
        ground: [f32; 3],
        words: impl FnOnce(&ID2D1RenderTarget) -> Result<()>,
    ) -> Result<()> {
        let kind = D2D1_RENDER_TARGET_PROPERTIES {
            r#type: D2D1_RENDER_TARGET_TYPE_SOFTWARE,
            pixelFormat: D2D1_PIXEL_FORMAT {
                format: DXGI_FORMAT_B8G8R8A8_UNORM,
                alphaMode: D2D1_ALPHA_MODE_IGNORE,
            },
            dpiX: 96.0,
            dpiY: 96.0,
            ..Default::default()
        };
        // SAFETY: the target is done with before the bitmap is.
        unsafe {
            let factory: ID2D1Factory = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
            let target = factory.CreateDCRenderTarget(&kind)?;
            let place = RECT {
                left: 0,
                top: 0,
                right: self.w,
                bottom: self.h,
            };
            target.BindDC(self.dc, &place)?;
            target.BeginDraw();
            target.Clear(Some(&colour(ground)));
            target.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_CLEARTYPE);
            let drawn = words(&target.cast()?);
            target.EndDraw(None, None)?;
            drawn
        }
    }

    fn pixels(&self) -> Vec<u8> {
        // SAFETY: the section has this size and lives as long as the sheet.
        let from = unsafe {
            let _ = GdiFlush();
            std::slice::from_raw_parts(self.pixels, (self.w * self.h * 4) as usize)
        };
        let mut pixels = from.to_vec();
        for pixel in pixels.chunks_exact_mut(4) {
            pixel[3] = 255;
        }
        pixels
    }
}

impl Drop for Sheet {
    fn drop(&mut self) {
        // SAFETY: made by `new`. The bitmap is deselected before it is deleted.
        unsafe {
            SelectObject(self.dc, self.before);
            let _ = DeleteObject(self.bitmap.into());
            let _ = DeleteDC(self.dc);
        }
    }
}
