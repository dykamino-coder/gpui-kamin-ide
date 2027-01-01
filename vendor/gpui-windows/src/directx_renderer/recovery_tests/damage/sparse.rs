//! KaminIDE patch: small edits far apart are redrawn and copied as their own
//! rectangles, also when frames gather before a draw, and the target equals
//! the whole frame byte for byte.

use super::*;
use gpui::{DamageRegion, RectSet};

const RED: usize = 0;
const CORNER: usize = 2;

/// The base frame with the quads at both ends of the window recoloured.
fn ends(hue: f32) -> Frame {
    let mut f = Frame::base();
    f.quads[RED].1 = hsla(hue, 0.9, 0.45, 1.);
    f.quads[CORNER].1 = hsla(hue + 0.2, 0.9, 0.45, 0.7);
    f
}

fn whole(device: &DirectXDevices, f: &Frame) -> Vec<u8> {
    draw_chain(device, &[f]).0
}

/// A renderer and the scene it drew last.
struct Chain<'a> {
    device: &'a DirectXDevices,
    r: DirectXRenderer,
    previous: Scene,
    id: u64,
}

impl<'a> Chain<'a> {
    fn new(device: &'a DirectXDevices, first: &Frame) -> Self {
        let mut chain = Self {
            device,
            r: offscreen(device, W, H),
            previous: Scene::default(),
            id: 0,
        };
        chain.draw(first);
        chain
    }

    fn next(&mut self, f: &Frame) -> Scene {
        let mut s = f.scene();
        self.id += 1;
        s.note_frame_damage(&self.previous, self.id, (W, H));
        s
    }

    /// Draws `f`; the rectangles it rasterized.
    fn draw(&mut self, f: &Frame) -> Vec<[u32; 4]> {
        let s = self.next(f);
        self.r.draw(&s, WindowBackgroundAppearance::Opaque).unwrap();
        self.previous = s;
        let (got, want) = (target_bytes(&mut self.r), whole(self.device, f));
        assert!(
            got == want,
            "{} pixels differ from the whole frame",
            differing(&got, &want)
        );
        self.r.retained.drawn.rects.clone()
    }

    /// Plans `f` as a frame whose draw is dropped: its damage stays owed.
    fn skip(&mut self, f: &Frame) {
        let s = self.next(f);
        self.r.plan_frame(&s, WindowBackgroundAppearance::Opaque);
        self.previous = s;
    }
}

fn px(rects: &[[u32; 4]]) -> u32 {
    rects.iter().map(|r| r[2] * r[3]).sum()
}

#[test]
fn two_edits_far_apart_redraw_only_their_own_pixels() {
    let device = DirectXDevices::new().unwrap();
    let mut chain = Chain::new(&device, &Frame::base());
    let rects = chain.draw(&ends(0.7));
    // Include the one-pixel antialiasing border.
    assert_eq!(rects.len(), 2, "{rects:?}");
    let SceneDamage::Rect { width, height, .. } = chain.previous.frame_damage().0 else {
        panic!("expected known damage");
    };
    assert_eq!(width * height, 39_904);
    assert_eq!(px(&rects), 4_368, "{rects:?}");
    assert!(px(&rects) < width * height / 9);
}

#[test]
fn edits_of_frames_that_were_not_drawn_stay_apart() {
    let device = DirectXDevices::new().unwrap();
    let base = Frame::base();
    let mut chain = Chain::new(&device, &base);
    let mut first = base.clone();
    first.quads[RED].1 = hsla(0.7, 0.9, 0.45, 1.);
    chain.skip(&first);
    let mut both = first.clone();
    both.quads[CORNER].1 = hsla(0.9, 0.9, 0.45, 0.7);
    let rects = chain.draw(&both);
    assert_eq!(rects.len(), 2, "{rects:?}");
    assert!(px(&rects) < 2 * (60 * 40 + 40 * 40), "{rects:?}");
}

#[test]
fn a_group_between_two_edits_keeps_its_image() {
    let device = DirectXDevices::new().unwrap();
    let mut chain = Chain::new(&device, &Frame::base());
    // The group lies inside the rectangle around both edits, outside each.
    let needed = |rects: &[[u32; 4]]| Frame::base().scene().groups_needed(rects);
    assert_eq!(needed(&[[0, 0, W, H]]), [true]);
    let rects = chain.draw(&ends(0.3));
    assert_eq!(needed(&rects), [false], "{rects:?}");
    // An edit of the group and of one end: both are drawn, still apart.
    let mut grouped = ends(0.3);
    grouped.group_color = hsla(0.05, 0.9, 0.5, 1.);
    grouped.quads[RED].1 = hsla(0.5, 0.9, 0.45, 1.);
    let rects = chain.draw(&grouped);
    assert_eq!(needed(&rects), [true], "{rects:?}");
    assert!(px(&rects) < W * H / 3, "{rects:?}");
}

#[test]
fn a_back_buffer_owes_the_rectangles_of_every_frame_it_missed() {
    let device = DirectXDevices::new().unwrap();
    let mut chain = Chain::new(&device, &Frame::base());
    chain.r.retained.pending = std::array::from_fn(|_| DamageRegion::unchanged());
    let first = chain.draw(&ends(0.7));
    let mut moved = ends(0.7);
    moved.quads[3].1 = hsla(0.4, 0.9, 0.5, 1.);
    let second = chain.draw(&moved);
    let owed = RectSet::of_pixels(first.into_iter().chain(second));
    for pending in &chain.r.retained.pending {
        assert_eq!(*pending, DamageRegion::Known(owed.clone()));
    }
}
