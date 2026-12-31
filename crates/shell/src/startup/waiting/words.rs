//! The words of the waiting window, and its whole picture in memory.

use super::picture::{self, CARD, Wear};
use kamin_theme::Color;
use windows::Win32::Foundation::{COLORREF, HWND, RECT};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::core::w;

/// Reuse the background when the reason for waiting changes.
pub(super) struct Picture {
    from: HDC,
    w: i32,
    h: i32,
    scale: f32,
    ink: Color,
    detail: Color,
}

pub(super) unsafe fn prepare(wear: &Wear, hwnd: HWND, w: i32, h: i32) -> Option<Picture> {
    unsafe {
        let scale = GetDpiForWindow(hwnd).max(96) as f32 / 96.0;
        let pixels = picture::draw(wear, (w as u32, h as u32), scale);
        let dc = CreateCompatibleDC(None);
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
        let mut to = std::ptr::null_mut();
        let bitmap = CreateDIBSection(Some(dc), &kind, DIB_RGB_COLORS, &mut to, None, 0).ok()?;
        let from = pixels.as_raw();
        std::ptr::copy_nonoverlapping(from.as_ptr(), to.cast::<u8>(), from.len());
        SelectObject(dc, bitmap.into());
        let font = crate::startup::GEIST;
        let mut fonts = 0;
        AddFontMemResourceEx(font.as_ptr().cast(), font.len() as u32, None, &mut fonts);
        let glass = &wear.palette.glass;
        Some(Picture {
            from: dc,
            w,
            h,
            scale,
            ink: glass.ink,
            detail: glass.ink_2,
        })
    }
}

impl Picture {
    pub(super) unsafe fn paint(&self, dc: HDC) {
        let Self {
            from,
            w,
            h,
            scale,
            ink,
            detail,
        } = *self;
        let (title, text) = super::STAGE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .words();
        unsafe {
            let _ = BitBlt(dc, 0, 0, w, h, Some(from), 0, 0, SRCCOPY);
            SetBkMode(dc, TRANSPARENT);
            let top = (h as f32 - CARD.1 * scale) / 2.0;
            let lines = [
                (title, 15.0, 600, 22.0, ink),
                (text, 13.0, 400, 51.0, detail),
            ];
            for (text, size, weight, down, colour) in lines {
                words(
                    dc,
                    text,
                    (size * scale, weight),
                    colour,
                    RECT {
                        left: 0,
                        top: (top + down * scale) as i32,
                        right: w,
                        bottom: h,
                    },
                );
            }
        }
    }
}

unsafe fn words(dc: HDC, text: &str, (size, weight): (f32, i32), colour: Color, mut place: RECT) {
    let part = |part: f32| (part.clamp(0.0, 1.0) * 255.0).round() as u32;
    let mut text: Vec<u16> = text.encode_utf16().collect();
    unsafe {
        let font = CreateFontW(
            -(size.round() as i32),
            0,
            0,
            0,
            weight,
            0,
            0,
            0,
            DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            CLEARTYPE_QUALITY,
            0,
            w!("Geist"),
        );
        let before = SelectObject(dc, font.into());
        SetTextColor(
            dc,
            COLORREF(part(colour.r) | part(colour.g) << 8 | part(colour.b) << 16),
        );
        DrawTextW(
            dc,
            &mut text,
            &mut place,
            DT_CENTER | DT_SINGLELINE | DT_NOPREFIX,
        );
        SelectObject(dc, before);
        let _ = DeleteObject(font.into());
    }
}
