//! What is left of a rectangle around others.

use gpui::{Bounds, Pixels, point, px};

/// The parts of `whole` outside `hole`, at most four.
pub(crate) fn around(whole: Bounds<Pixels>, hole: Bounds<Pixels>) -> Vec<Bounds<Pixels>> {
    let cut = whole.intersect(&hole);
    if cut.size.width <= px(0.) || cut.size.height <= px(0.) {
        return vec![whole];
    }
    let (left, top, right, bottom) = (whole.left(), whole.top(), whole.right(), whole.bottom());
    [
        (left, top, right, cut.top()),
        (left, cut.bottom(), right, bottom),
        (left, cut.top(), cut.left(), cut.bottom()),
        (cut.right(), cut.top(), right, cut.bottom()),
    ]
    .into_iter()
    .filter(|(x0, y0, x1, y1)| x1 > x0 && y1 > y0)
    .map(|(x0, y0, x1, y1)| Bounds::from_corners(point(x0, y0), point(x1, y1)))
    .collect()
}

/// The parts of `whole` outside all of `holes`.
pub(crate) fn around_all(whole: Bounds<Pixels>, holes: &[Bounds<Pixels>]) -> Vec<Bounds<Pixels>> {
    holes.iter().fold(vec![whole], |parts, hole| {
        parts
            .into_iter()
            .flat_map(|part| around(part, *hole))
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(x: f32, y: f32, w: f32, h: f32) -> Bounds<Pixels> {
        Bounds::new(point(px(x), px(y)), gpui::size(px(w), px(h)))
    }

    fn area(parts: &[Bounds<Pixels>]) -> f32 {
        let of = |b: &Bounds<Pixels>| f32::from(b.size.width) * f32::from(b.size.height);
        parts.iter().map(of).sum()
    }

    #[test]
    fn parts_and_holes_make_up_the_whole() {
        let whole = at(0., 0., 100., 100.);
        let holes = [at(10., 10., 20., 20.), at(50., 0., 50., 30.)];
        let parts = around_all(whole, &holes);
        assert_eq!(area(&parts), 100. * 100. - 400. - 1500.);
        for part in &parts {
            for hole in &holes {
                let both = part.intersect(hole).size;
                assert!(both.width <= px(0.) || both.height <= px(0.));
            }
        }
    }

    #[test]
    fn a_hole_beside_the_rectangle_takes_nothing() {
        let whole = at(0., 0., 10., 10.);
        assert_eq!(around(whole, at(20., 0., 5., 5.)), vec![whole]);
        assert_eq!(around(whole, whole), vec![]);
    }
}
