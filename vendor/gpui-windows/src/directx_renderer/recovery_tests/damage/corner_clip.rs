//! KaminIDE patch: a primitive's rounded clip (`CornerClip`) leaves the
//! pixels outside the rounded rectangle as the frame without the primitive,
//! keeps the pixels inside it, and draws the same bytes on the GPU and on
//! WARP, for every instance kind that carries it (css-overflow-3
//! §corner-clipping).

use super::*;
use gpui::{
    AtlasKey, CornerClip, CornerEllipse, Curve, CurveId, FontId, GlyphId, ImageId, MonochromeSprite, Path, PlatformAtlas, PolychromeSprite,
    RenderGlyphParams, RenderImageParams, SubpixelSprite, TransformationMatrix, Underline, point, px,
};
use std::borrow::Cow;

const CW: u32 = 100;
const CH: u32 = 80;

fn clip() -> CornerClip {
    CornerClip { bounds: b(10., 10., 80., 60.), radii_x: [20.; 4], radii_y: [20., 20., 12., 30.] }
}

fn full_mask() -> ContentMask<ScaledPixels> {
    ContentMask { bounds: b(0., 0., CW as f32, CH as f32) }
}

fn ink_tile(r: &DirectXRenderer) -> gpui::AtlasTile {
    let size = Size { width: DevicePixels(8), height: DevicePixels(8) };
    let key = AtlasKey::Image(RenderImageParams { image_id: ImageId(901), frame_index: 0 });
    let mut bytes = Some([0u8, 0, 0, 255].repeat(8 * 8));
    r.atlas.get_or_insert_with(key, &mut || Ok(Some((size, Cow::Owned(bytes.take().unwrap()))))).unwrap().unwrap()
}

/// A fully covering 8×8 glyph tile in the monochrome (one byte a texel) or
/// the subpixel (four bytes a texel) atlas.
fn glyph_tile(r: &DirectXRenderer, subpixel: bool) -> gpui::AtlasTile {
    let size = Size { width: DevicePixels(8), height: DevicePixels(8) };
    let key = AtlasKey::Glyph(RenderGlyphParams {
        font_id: FontId(901),
        glyph_id: GlyphId(subpixel as u32),
        font_size: px(8.),
        subpixel_variant: Default::default(),
        scale_factor: 1.,
        is_emoji: false,
        subpixel_rendering: subpixel,
        dilation: 0,
    });
    let mut bytes = Some(vec![255u8; 8 * 8 * if subpixel { 4 } else { 1 }]);
    r.atlas.get_or_insert_with(key, &mut || Ok(Some((size, Cow::Owned(bytes.take().unwrap()))))).unwrap().unwrap()
}

/// A filled rectangle over the whole target as a path (two triangles).
fn rect_path(ink: gpui::Hsla, clip: CurveId) -> Path<ScaledPixels> {
    let (w, h) = (CW as f32, CH as f32);
    let mut path = Path::new(point(px(0.), px(0.)));
    for (x, y) in [(w, 0.), (w, h), (0., h)] {
        path.line_to(point(px(x), px(y)));
    }
    path.content_mask = ContentMask { bounds: Bounds { origin: point(px(0.), px(0.)), size: Size { width: px(w), height: px(h) } } };
    path.color = ink.into();
    path.corner_clip = clip;
    path.scale(1.)
}

/// One black primitive of `kind` over the whole target, through the curve
/// node `clip` (held by the caller).
fn scene(r: &DirectXRenderer, kind: &str, clip: CurveId) -> Scene {
    // Black over the white opaque frame.
    let ink = hsla(0., 0., 0., 1.);
    let all = b(0., 0., CW as f32, CH as f32);
    let mut s = Scene::default();
    match kind {
        "quad" | "elliptical quad" => {
            let mut q = quad([0., 0., CW as f32, CH as f32], ink);
            q.content_mask = full_mask();
            q.corner_radii = Corners::default();
            if kind == "elliptical quad" {
                q.ellipse = CornerEllipse { on: 1, ..Default::default() };
            }
            q.corner_clip = clip;
            s.insert_primitive(q);
        }
        "shadow" => s.insert_primitive(Shadow {
            order: 0,
            corner_clip: clip,
            blur_radius: ScaledPixels(0.),
            bounds: all,
            corner_radii: Corners::default(),
            content_mask: full_mask(),
            color: ink,
            element_bounds: Bounds::default(),
            element_corner_radii: Corners::default(),
            inset: 0,
            pad: 0,
        }),
        "underline" => s.insert_primitive(Underline {
            order: 0,
            pad: 0,
            corner_clip: clip,
            bounds: all,
            content_mask: full_mask(),
            color: ink,
            thickness: ScaledPixels(CH as f32),
            wavy: false.into(),
        }),
        "sprite" => s.insert_primitive(PolychromeSprite {
            wash: Default::default(),
            order: 0,
            pad: 0,
            grayscale: false.into(),
            opacity: 1.,
            bounds: all,
            content_mask: full_mask(),
            corner_radii: Corners::default(),
            tile: ink_tile(r),
            pattern: Size::default(),
            corner_clip: clip,
            transformation: TransformationMatrix::unit(),
        }),
        "mono glyph" => s.insert_primitive(MonochromeSprite {
            order: 0,
            pad: 0,
            bounds: all,
            content_mask: full_mask(),
            color: ink,
            tile: glyph_tile(r, false),
            corner_clip: clip,
            transformation: TransformationMatrix::unit(),
        }),
        "subpixel glyph" => s.insert_primitive(SubpixelSprite {
            order: 0,
            pad: 0,
            bounds: all,
            content_mask: full_mask(),
            color: ink,
            tile: glyph_tile(r, true),
            corner_clip: clip,
            transformation: TransformationMatrix::unit(),
        }),
        "path" => s.insert_primitive(rect_path(ink, clip)),
        _ => unreachable!(),
    }
    s.finish();
    s
}

fn image(r: &mut DirectXRenderer, s: &Scene) -> Vec<u8> {
    r.render_to_image(s, WindowBackgroundAppearance::Opaque).unwrap().into_raw()
}

#[test]
fn a_rounded_clip_cuts_every_instance_kind_alike_on_both_adapters() {
    use crate::GpuAdapterPreference as P;
    let at = |x: u32, y: u32| ((y * CW + x) * 4) as usize;
    let mut frames: Vec<(String, Vec<u8>)> = Vec::new();
    for (p, name) in [(P::Default, "default"), (P::Software, "software")] {
        let Ok(device) = DirectXDevices::with_instrumentation(p, gpui::Instrumentation::default()) else {
            continue;
        };
        let mut r = offscreen(&device, CW, CH);
        let empty = image(&mut r, &{
            let mut s = Scene::default();
            s.finish();
            s
        });
        for kind in ["quad", "elliptical quad", "shadow", "underline", "sprite", "mono glyph", "subpixel glyph", "path"] {
            let curve = Curve::new(clip());
            let (plain, rounded) = (scene(&r, kind, CurveId::NONE), scene(&r, kind, curve.id()));
            let unclipped = image(&mut r, &plain);
            let clipped = image(&mut r, &rounded);
            let px = |f: &[u8], x, y| f[at(x, y)..at(x, y) + 4].to_vec();
            // Outside the rectangle, and inside it beyond a corner's curve
            // (top left: centre 30,30, radius 20; bottom left: rx 20, ry 30).
            for (x, y) in [(4, 40), (50, 75), (11, 11), (11, 68)] {
                assert_eq!(px(&clipped, x, y), px(&empty, x, y), "{name} {kind}: {x},{y} is clipped");
            }
            // Inside the curve and the sides, the primitive as it is.
            for (x, y) in [(50, 40), (30, 30), (12, 40), (80, 60)] {
                assert_eq!(px(&clipped, x, y), px(&unclipped, x, y), "{name} {kind}: {x},{y} is kept");
                assert_ne!(px(&clipped, x, y), px(&empty, x, y), "{name} {kind}: {x},{y} is painted");
            }
            // The curve is antialiased: the pixel centred 0.11 px past the
            // top left circle is partly covered.
            let edge = px(&clipped, 13, 18);
            assert!(edge != px(&empty, 13, 18) && edge != px(&unclipped, 13, 18), "{name} {kind}: 13,18 on the curve is {edge:?}");
            frames.push((kind.to_string(), clipped));
        }
    }
    // The second adapter draws each kind's bytes as the first.
    let kinds = frames.len() / 2;
    if frames.len() == kinds * 2 && kinds > 0 {
        for i in 0..kinds {
            let (a, b) = (&frames[i], &frames[i + kinds]);
            assert!(a.1 == b.1, "{}: {} pixels differ between the adapters", a.0, differing(&a.1, &b.1));
        }
    }
}
