//! Pixels that Direct2D can write on without a graphics device.

use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Direct2D::Common::*;
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::Graphics::Gdi::*;
use windows::core::{Interface as _, Result};

pub(super) fn colour([r, g, b]: [f32; 3]) -> D2D1_COLOR_F {
    D2D1_COLOR_F {
        r: r / 255.0,
        g: g / 255.0,
        b: b / 255.0,
        a: 1.0,
    }
}

pub(super) struct Sheet {
    dc: HDC,
    bitmap: HBITMAP,
    before: HGDIOBJ,
    pixels: *const u8,
    w: i32,
    h: i32,
}

impl Sheet {
    pub(super) fn new(w: i32, h: i32) -> Result<Self> {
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

    pub(super) fn draw(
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

    pub(super) fn pixels(&self) -> Vec<u8> {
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
