//! The rounded clip (`CurveId`) in the comparison of a moved frame (review
//! blocker 49-2) and of a frame in place (49-3): a curve is compared as
//! geometry. One that moves with its content is equal moved; one that stays
//! while the content moves under it clips as a mask whose corners differ.

use crate::scene::{CornerClip, Curve, CurveId, FrameShift, Scene, SceneDamage};
use crate::{Background, Bounds, ContentMask, Hsla, Path, Quad, ScaledPixels, blue, point, px, red, size};

const W: u32 = 512;
const H: u32 = 512;

fn rect(x: f32, y: f32, w: f32, h: f32) -> Bounds<ScaledPixels> {
    Bounds { origin: point(ScaledPixels(x), ScaledPixels(y)), size: size(ScaledPixels(w), ScaledPixels(h)) }
}

fn rounded(b: Bounds<ScaledPixels>, r: f32) -> Curve {
    Curve::new(CornerClip { bounds: b, radii_x: [r; 4], radii_y: [r; 4] })
}

fn quad(b: Bounds<ScaledPixels>, color: Hsla, mask: Bounds<ScaledPixels>, curve: CurveId) -> Quad {
    Quad { bounds: b, content_mask: ContentMask { bounds: mask }, background: Background::from(color), corner_clip: curve, ..Default::default() }
}

fn scene(quads: &[Quad]) -> Scene {
    let mut s = Scene::default();
    for (i, q) in quads.iter().enumerate() {
        let mut q = *q;
        q.order = i as u32 + 1;
        s.quads.push(q);
    }
    s
}

fn step(old: Scene, new: Scene, d: (i32, i32)) -> FrameShift {
    let mut old = old;
    old.note_frame_damage(&Scene::default(), 1, (W, H));
    let mut new = new;
    new.note_frame_damage_moved(&old, 2, (W, H), Some(Ok(d)));
    let miss = new.frame_shift_miss();
    new.frame_shift().cloned().unwrap_or_else(|| panic!("the step is a move: {miss:?}"))
}

fn redrawn(shift: &FrameShift, x: u32, y: u32) -> bool {
    shift.redraw.iter().any(|r| r[0] <= x && x < r[0] + r[2] && r[1] <= y && y < r[1] + r[3])
}

/// Stripes scrolled by `top` under a scroller's rounded clip that stays (64
/// px from the window's corner, 16 px corners): the step moves the content
/// under the curve, and the cells of the curve's corners draw new pixels.
fn scroller(top: f32, curve: &Curve) -> Scene {
    let clip = rect(64., 64., 384., 384.);
    let mut quads = vec![quad(rect(0., 0., W as f32, H as f32), Hsla::white(), rect(0., 0., W as f32, H as f32), CurveId::NONE)];
    for k in 0..16 {
        let color = if k % 2 == 0 { red() } else { blue() };
        quads.push(quad(rect(64., top + 32. * k as f32, 384., 32.), color, clip, curve.id()));
    }
    scene(&quads)
}

#[test]
fn a_curve_that_stays_redraws_its_corners_as_the_content_moves_under_it() {
    let curve = rounded(rect(64., 64., 384., 384.), 16.);
    let shift = step(scroller(0., &curve), scroller(-32., &curve), (0, -32));
    // The top left corner of the curve, in a cell whose masks agree.
    assert!(redrawn(&shift, 66, 66), "{shift:?}");
    assert!(redrawn(&shift, 445, 66), "{shift:?}");
    // The middle of the scroller is a copy.
    assert!(!redrawn(&shift, 256, 256), "{shift:?}");
}

/// A rounded card scrolled by `top` with the content around it, its curve
/// moving with it (a new node each frame, `corner_clip::moved`).
fn cards(top: f32) -> (Scene, Curve) {
    let card = rounded(rect(32., top + 96., 96., 64.), 12.);
    let mut quads = vec![quad(rect(0., top, W as f32, 600.), Hsla::white(), rect(0., 0., W as f32, H as f32), CurveId::NONE)];
    quads.push(quad(rect(32., top + 96., 96., 64.), red(), rect(0., 0., W as f32, H as f32), card.id()));
    quads.push(quad(rect(40., top + 140., 120., 8.), blue(), rect(0., 0., W as f32, H as f32), card.id()));
    (scene(&quads), card)
}

#[test]
fn a_curve_that_moves_with_its_content_is_a_copy() {
    let ((old, _a), (new, _b)) = (cards(0.), cards(-20.));
    let shift = step(old, new, (0, -20));
    assert_eq!(shift.redraw, vec![[0, H - 20, W, 20]], "only the uncovered strip");
}

fn path(curve: CurveId) -> Path<ScaledPixels> {
    let mut path = Path::new(point(px(20.), px(20.)));
    path.line_to(point(px(60.), px(20.)));
    path.line_to(point(px(40.), px(60.)));
    let mut path = path.scale(1.);
    let mask = ContentMask { bounds: rect(0., 0., W as f32, H as f32) };
    path.content_mask = mask;
    path.vertices.iter_mut().for_each(|v| v.content_mask = mask);
    path.color = Background::from(red());
    path.corner_clip = curve;
    path.order = 1;
    path
}

#[test]
fn a_path_whose_curve_changes_is_damage() {
    let (a, b) = (rounded(rect(16., 16., 64., 64.), 8.), rounded(rect(16., 16., 64., 64.), 20.));
    let mut old = Scene::default();
    old.paths.push(path(a.id()));
    old.note_frame_damage(&Scene::default(), 1, (W, H));
    let mut new = Scene::default();
    new.paths.push(path(b.id()));
    new.note_frame_damage(&old, 2, (W, H));
    assert_ne!(new.frame_damage().0, SceneDamage::Unchanged, "the corner moved");
}
