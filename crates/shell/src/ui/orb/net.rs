//! The shape of the sign: dots in a net on a ball, and their picture at a turn.
//!
//! The page draws the same ball with the same arithmetic (`lib/orb.ts`), so that
//! one can take over from the other: `orb.fixture.json` holds both to it. The ball
//! is the same three times around: a third of its turn is all there is to draw.

use std::f64::consts::TAU;

/// Pictures in a third of the turn.
pub(super) const STEPS: u64 = 60;
/// What the axis leans to the person.
const LEAN: f64 = 0.42;
const LINE: f64 = 0.7;

pub(super) struct Ball {
    pub(super) size: f32,
    /// Dots in a third of it.
    dots: usize,
    /// The radius of a dot at the back, and what it gains to the front.
    dot: [f64; 2],
}

pub(super) static LARGE: Ball = Ball {
    size: 60.0,
    dots: 15,
    dot: [0.6, 0.9],
};
pub(super) static SMALL: Ball = Ball {
    size: 24.0,
    dots: 7,
    dot: [0.5, 0.6],
};

type Dot = [f64; 3];

impl Ball {
    pub(super) fn is_large(&self) -> bool {
        self.dots == LARGE.dots
    }

    fn net(&self) -> (Vec<Dot>, Vec<[usize; 2]>) {
        let rows = self.dots as f64;
        let dots: Vec<Dot> = (0..self.dots * 3)
            .map(|at| {
                let row = (at / 3) as f64;
                let y = 1.0 - 2.0 * (row + 0.5) / rows;
                let round = (1.0 - y * y).sqrt();
                // The golden angle for three spirals, and a little off it: a net
                // that is too even looks like a grid.
                let turn = row * 0.79998 + (row * 7.3).sin() * 0.16 + (at % 3) as f64 * TAU / 3.0;
                [turn.cos() * round, y, turn.sin() * round]
            })
            .collect();
        let near = 4.25 / (dots.len() as f64).sqrt();
        let apart = |a: &Dot, b: &Dot| {
            let square: f64 = a.iter().zip(b).map(|(a, b)| (a - b) * (a - b)).sum();
            square.sqrt()
        };
        let lines = (0..dots.len())
            .flat_map(|a| (a + 1..dots.len()).map(move |b| [a, b]))
            .filter(|[a, b]| apart(&dots[*a], &dots[*b]) < near)
            .collect();
        (dots, lines)
    }

    /// How much each point of a square with `side` of them is covered at the
    /// picture `step`, 0 to 255.
    pub(super) fn picture(&self, side: usize, step: u64) -> Vec<u8> {
        let (dots, lines) = self.net();
        let scale = side as f64 / f64::from(self.size);
        let middle = side as f64 / 2.0;
        let reach = (f64::from(self.size) / 2.0 - 2.0) * scale;
        let (sin, cos) = (TAU / 3.0 * step as f64 / STEPS as f64).sin_cos();
        let (lean_sin, lean_cos) = LEAN.sin_cos();
        let seen: Vec<Dot> = dots
            .iter()
            .map(|[x, y, z]| {
                let (x, z) = (x * cos + z * sin, z * cos - x * sin);
                let depth = (z * lean_cos + y * lean_sin + 1.0) / 2.0;
                let y = y * lean_cos - z * lean_sin;
                [middle + x * reach, middle + y * reach, depth]
            })
            .collect();
        let mut sheet = Sheet {
            side,
            through: vec![1.0; side * side],
        };
        for [a, b] in lines {
            let (a, b) = (seen[a], seen[b]);
            sheet.line(a, b, LINE * scale, 0.05 + 0.15 * (a[2] + b[2]));
        }
        for dot in seen {
            let radius = (self.dot[0] + self.dot[1] * dot[2]) * scale;
            sheet.dot(dot, radius, 0.2 + 0.8 * dot[2]);
        }
        let covered = |through: f64| (255.0 * (1.0 - through) + 0.5).floor() as u8;
        sheet.through.into_iter().map(covered).collect()
    }
}

struct Sheet {
    side: usize,
    /// What is still seen through each point.
    through: Vec<f64>,
}

impl Sheet {
    fn cover(&mut self, x: f64, y: f64, share: f64) {
        let inside = 0.0..self.side as f64;
        if share > 0.0 && inside.contains(&x) && inside.contains(&y) {
            self.through[y as usize * self.side + x as usize] *= 1.0 - share;
        }
    }

    fn dot(&mut self, [x, y, _]: Dot, radius: f64, ink: f64) {
        let edge = radius + 0.5;
        for row in (y - edge).floor() as i64..=(y + edge).floor() as i64 {
            for at in (x - edge).floor() as i64..=(x + edge).floor() as i64 {
                let (at, row) = (at as f64, row as f64);
                let far = (at + 0.5 - x).hypot(row + 0.5 - y);
                self.cover(at, row, ink * (edge - far).clamp(0.0, 1.0));
            }
        }
    }

    /// Along the longer way, the few points across it at each step.
    fn line(&mut self, a: Dot, b: Dot, width: f64, ink: f64) {
        let flat = (b[0] - a[0]).abs() >= (b[1] - a[1]).abs();
        let (along, across) = if flat { (0, 1) } else { (1, 0) };
        let (from, to) = if a[along] <= b[along] { (a, b) } else { (b, a) };
        let length = to[along] - from[along];
        if length < 1e-6 {
            return;
        }
        let slope = (to[across] - from[across]) / length;
        let straight = 1.0 / (1.0 + slope * slope).sqrt();
        let (half, full) = ((width + 1.0) / 2.0, width.min(1.0));
        let band = half / straight;
        for step in from[along].floor() as i64..=to[along].floor() as i64 {
            let step = step as f64;
            // The ends cover only a part of their point.
            let part = (step + 1.0).min(to[along]) - step.max(from[along]);
            let middle = from[across] + slope * (step + 0.5 - from[along]);
            for side in (middle - band).floor() as i64..=(middle + band).floor() as i64 {
                let side = side as f64;
                let far = (side + 0.5 - middle).abs() * straight;
                let share = ink * part * (half - far).clamp(0.0, full);
                let (x, y) = if flat { (step, side) } else { (side, step) };
                self.cover(x, y, share);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine as _;

    #[derive(serde::Deserialize)]
    struct Fixture {
        low: f32,
        step: u64,
        steps: u64,
        pictures: Vec<Picture>,
    }

    #[derive(serde::Deserialize)]
    struct Picture {
        ball: String,
        side: usize,
        at: u64,
        covered: String,
    }

    /// The page checks its own pictures against the same file (`lib/orb.test.ts`).
    #[test]
    fn the_ball_is_the_one_that_the_page_draws() {
        let fixture = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../extensions/claude-bridge/webview/src/lib/orb.fixture.json"
        );
        let text = std::fs::read_to_string(fixture).unwrap();
        let fixture: Fixture = serde_json::from_str(&text).unwrap();
        let ours = (super::super::LOW_PANEL, super::super::STEP_MS, STEPS);
        assert_eq!(ours, (fixture.low, fixture.step, fixture.steps));
        for picture in fixture.pictures {
            let (side, step) = (picture.side, picture.at);
            let ball = picture.ball;
            let drawn = if ball == "large" { &LARGE } else { &SMALL }.picture(side, step);
            let page = base64::prelude::BASE64_STANDARD
                .decode(picture.covered)
                .unwrap();
            let worst = drawn.iter().zip(&page).map(|(a, b)| a.abs_diff(*b)).max();
            assert_eq!(drawn.len(), page.len());
            assert!(worst <= Some(1), "{ball} {side} {step}: {worst:?}");
        }
    }

    #[test]
    fn a_third_of_the_turn_ends_where_it_began() {
        for ball in [&LARGE, &SMALL] {
            let side = ball.size as usize;
            let (first, last) = (ball.picture(side, 0), ball.picture(side, STEPS));
            assert!(first.iter().zip(&last).all(|(a, b)| a.abs_diff(*b) <= 1));
            assert_ne!(first, ball.picture(side, 1), "it moves with every step");
        }
    }
}
