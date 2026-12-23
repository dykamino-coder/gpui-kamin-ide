//! Отрисовка готового кадра; владение идентификатором остаётся у элемента.
use super::element_registry::*;
use gpui::{Bounds, Corners, Pixels, px};
pub(super) fn paint(id: &str, radius: f32, bounds: Bounds<Pixels>, window: &mut gpui::Window) {
    remember_origin(id, &bounds);
    super::shared_texture::remember_device(window);
    super::shared_texture::drain_dead(window);
    let scale_pre = window.scale_factor();
    let want = (
        (f32::from(bounds.size.width) * scale_pre).round() as i32,
        (f32::from(bounds.size.height) * scale_pre).round() as i32,
    );
    if super::reveal::covers(id) {
        // Кадр без перерисовки окна сюда не попадёт: его конец ожидания закажет сам.
        super::page_frame::painted(id, None, want);
        window.paint_quad(gpui::fill(bounds, p_bg()).corner_radii(Corners::all(px(radius))));
        return;
    }
    let _tex_started = std::time::Instant::now();
    let got = super::shared_texture::texture_for(id, window, want);
    super::diag::tex_took(_tex_started.elapsed().as_micros() as u32);
    super::page_frame::painted(id, None, want);
    if let Some(tex) = got {
        let (tw, th) = tex.size();
        let scale = window.scale_factor();
        let want_w = (f32::from(bounds.size.width) * scale).round() as i32;
        let want_h = (f32::from(bounds.size.height) * scale).round() as i32;
        let mismatched = super::frame_size::mismatch(id, (tw, th), (want_w, want_h), scale);
        if mismatched {
            super::diag::cropped();
            super::frame_size::nudge_if_lost(id);
            note_mismatch(id);
        } else {
            clear_mismatch(id);
        }
        window.paint_quad(gpui::fill(bounds, p_bg()).corner_radii(Corners::all(px(radius))));
        let big_mismatch = (tw - want_w).abs() * 10 > want_w || (th - want_h).abs() * 10 > want_h;
        let stale = big_mismatch && mismatch_ms(id) > STRETCH_AFTER_MS;
        if stale {
            super::diag::stretched();
            // Ввод — по этому кадру: страница всё ещё его размера (H37).
            remember_stretched(id, (tw as f32 / scale, th as f32 / scale));
            window.paint_external_texture(
                gpui::Bounds {
                    origin: bounds.origin,
                    size: bounds.size,
                },
                Corners::all(px(radius)),
                &tex.cropped(tw, th),
            );
            return;
        }
        let mut draw_w = (tw as f32 / scale).min(f32::from(bounds.size.width));
        let mut draw_h = (th as f32 / scale).min(f32::from(bounds.size.height));
        let mut snapped = false;
        if f32::from(bounds.size.width) - draw_w <= 1.0
            && (f32::from(bounds.size.width) - draw_w).abs() > f32::EPSILON
        {
            draw_w = f32::from(bounds.size.width);
            snapped = true;
        }
        if f32::from(bounds.size.height) - draw_h <= 1.0
            && (f32::from(bounds.size.height) - draw_h).abs() > f32::EPSILON
        {
            draw_h = f32::from(bounds.size.height);
            snapped = true;
        }
        let _ = snapped;
        super::diag::exact();
        let draw = gpui::Bounds {
            origin: bounds.origin,
            size: gpui::size(px(draw_w), px(draw_h)),
        };
        let crop_w = (draw_w * scale).round() as i32;
        let crop_h = (draw_h * scale).round() as i32;
        let shown = tex.cropped(crop_w, crop_h);
        let draw_px = gpui::Bounds {
            origin: gpui::point(
                gpui::DevicePixels((f32::from(bounds.origin.x) * scale).floor() as i32),
                gpui::DevicePixels((f32::from(bounds.origin.y) * scale).floor() as i32),
            ),
            size: gpui::size(gpui::DevicePixels(crop_w), gpui::DevicePixels(crop_h)),
        };
        let full_w = f32::from(bounds.size.width);
        let full_h = f32::from(bounds.size.height);
        let right_gap = full_w - draw_w >= radius;
        let bottom_gap = full_h - draw_h >= radius;
        let c = Corners {
            top_left: px(radius),
            top_right: if right_gap { px(0.) } else { px(radius) },
            bottom_left: if bottom_gap { px(0.) } else { px(radius) },
            bottom_right: if right_gap || bottom_gap {
                px(0.)
            } else {
                px(radius)
            },
        };
        let _ = &draw; // логический прямоугольник больше не нужен для кадра
        window.paint_external_texture_px(draw_px, c, &shown);
        if right_gap {
            let strip = shown.region(crop_w - 1, 0, 1, crop_h);
            let rect = gpui::Bounds {
                origin: gpui::point(bounds.origin.x + px(draw_w), bounds.origin.y),
                size: gpui::size(px(full_w - draw_w), px(draw_h)),
            };
            let c = Corners {
                top_right: px(radius),
                bottom_right: px(radius),
                ..Corners::default()
            };
            window.paint_external_texture(rect, c, &strip);
        }
        if bottom_gap {
            let strip = shown.region(0, crop_h - 1, crop_w, 1);
            let rect = gpui::Bounds {
                origin: gpui::point(bounds.origin.x, bounds.origin.y + px(draw_h)),
                size: gpui::size(px(full_w), px(full_h - draw_h)),
            };
            let c = Corners {
                bottom_left: px(radius),
                bottom_right: px(radius),
                ..Corners::default()
            };
            window.paint_external_texture(rect, c, &strip);
        }
        if !mismatched {
            super::page_frame::painted(id, super::shared_texture::shown_key(id), want);
        }
        if let Some((ptile, (rx, ry, rw, rh))) = super::popup::texture_for(id, window) {
            super::page_frame::painted(id, None, want);
            let rect = gpui::Bounds {
                origin: gpui::point(
                    bounds.origin.x + px(rx as f32),
                    bounds.origin.y + px(ry as f32),
                ),
                size: gpui::size(px(rw as f32), px(rh as f32)),
            };
            window.paint_external_texture(rect, Corners::default(), &ptile);
        }
        super::diag::paint();
        return;
    }
    if let Some(image) = super::frames::get(id) {
        let scale = window.scale_factor();
        let isz = image.size(0);
        let (iw, ih) = (isz.width.0 as f32 / scale, isz.height.0 as f32 / scale);
        let want_w = (f32::from(bounds.size.width) * scale).round() as i32;
        let want_h = (f32::from(bounds.size.height) * scale).round() as i32;
        let frame = (isz.width.0, isz.height.0);
        if super::frame_size::mismatch(id, frame, (want_w, want_h), scale) {
            super::diag::cropped();
            super::frame_size::nudge_if_lost(id);
        }
        window.paint_quad(gpui::fill(bounds, p_bg()).corner_radii(Corners::all(px(radius))));
        let draw = gpui::Bounds {
            origin: bounds.origin,
            size: gpui::size(
                px(iw.min(f32::from(bounds.size.width))),
                px(ih.min(f32::from(bounds.size.height))),
            ),
        };
        let reg_w = (f32::from(draw.size.width) * scale).round() as i32;
        let reg_h = (f32::from(draw.size.height) * scale).round() as i32;
        super::diag::exact();
        let region = gpui::Bounds {
            origin: gpui::point(gpui::DevicePixels(0), gpui::DevicePixels(0)),
            size: gpui::size(gpui::DevicePixels(reg_w), gpui::DevicePixels(reg_h)),
        };
        let _ = window.paint_image_region(draw, Corners::all(px(radius)), image, 0, false, region);
        if let Some((pimg, (rx, ry, rw, rh))) = super::popup::sw_frame(id) {
            let psz = pimg.size(0);
            let want_w = (rw as f32 * scale).round() as i32;
            let want_h = (rh as f32 * scale).round() as i32;
            let reg_w = want_w.min(psz.width.0).max(1);
            let reg_h = want_h.min(psz.height.0).max(1);
            let rect = gpui::Bounds {
                origin: gpui::point(
                    bounds.origin.x + px(rx as f32),
                    bounds.origin.y + px(ry as f32),
                ),
                size: gpui::size(px(reg_w as f32 / scale), px(reg_h as f32 / scale)),
            };
            let region = gpui::Bounds {
                origin: gpui::point(gpui::DevicePixels(0), gpui::DevicePixels(0)),
                size: gpui::size(gpui::DevicePixels(reg_w), gpui::DevicePixels(reg_h)),
            };
            let _ = window.paint_image_region(rect, Corners::default(), pimg, 0, false, region);
        }
        super::diag::sw_paint();
        super::diag::paint();
        return;
    }
    static WARNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
    if WARNED.swap(false, std::sync::atomic::Ordering::Relaxed) {
        println!("[cef] нет ни GPU-текстуры, ни software-кадра вью {id}");
    }
}
