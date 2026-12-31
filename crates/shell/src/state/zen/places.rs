//! Where the chats of the Zen mode stand: up to three equal columns, one chat
//! after another. A chat with nobody under it reaches down to the bottom.

/// A chat is never narrower or lower than this while the window allows it.
const LEAST_W: f32 = 380.0;
const LEAST_H: f32 = 380.0;
const MOST_COLUMNS: usize = 3;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Place {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Place {
    pub(crate) fn holds(&self, x: f32, y: f32) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }

    /// The least scrolling from `at` that shows the whole place, its top first.
    pub(crate) fn reveal(&self, at: f32, height: f32, gap: f32) -> f32 {
        let (first, last) = (self.y - gap, self.y + self.h + gap);
        if first < at {
            first
        } else {
            at.max((last - height).min(first))
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Places {
    pub chats: Vec<Place>,
    /// The height of all of them with the gaps around.
    pub height: f32,
}

/// `count` chats on a canvas of `w` x `h`, `gap` apart and `gap` from its sides.
pub(crate) fn places(count: usize, w: f32, h: f32, gap: f32) -> Places {
    if count == 0 {
        return Places::default();
    }
    let columns = (((w - gap) / (LEAST_W + gap)).floor() as usize)
        .clamp(1, MOST_COLUMNS)
        .min(count);
    let rows = count.div_ceil(columns);
    let row = ((h - gap) / rows as f32 - gap).max(LEAST_H).floor();
    let height = gap + rows as f32 * (row + gap);
    let height = if height > h + 1.0 { height } else { h };
    let column = ((w - gap) / columns as f32 - gap).max(1.0);
    let chats = (0..count)
        .map(|at| {
            let (line, side) = (at / columns, at % columns);
            let y = gap + line as f32 * (row + gap);
            let x = gap + side as f32 * (column + gap);
            // Whole points: a page half a point off would be blurred, and the
            // sides of two that touch have to be one side.
            let (left, end) = (x.round(), (x + column).round());
            let bottom = if at + columns < count {
                (y + row).round()
            } else {
                height - gap
            };
            Place {
                x: left,
                y: y.round(),
                w: end - left,
                h: bottom - y.round(),
            }
        })
        .collect();
    Places { chats, height }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn five_chats_are_three_columns_and_the_third_is_full_height() {
        let all = places(5, 1742.0, 1000.0, 8.0);
        assert_eq!(all.height, 1000.0);
        let c = &all.chats;
        assert_eq!((c[0].y, c[1].y, c[2].y), (8.0, 8.0, 8.0));
        assert_eq!((c[3].x, c[4].x), (c[0].x, c[1].x));
        assert_eq!(c[2].y + c[2].h, 992.0);
        assert_eq!(c[3].y + c[3].h, 992.0);
        assert!((c[0].w - c[2].w).abs() <= 1.0);
        assert_eq!(c[2].x + c[2].w, 1734.0);
    }

    #[test]
    fn joined_chats_meet_and_reach_all_sides() {
        let all = places(8, 1742.0, 1001.0, 0.0);
        let c = &all.chats;
        assert_eq!((c[0].x, c[0].y, c[2].x + c[2].w), (0.0, 0.0, 1742.0));
        for at in [0, 1, 3, 4] {
            assert_eq!(c[at].x + c[at].w, c[at + 1].x);
            assert_eq!(c[at].y + c[at].h, c[at + 3].y);
        }
        assert_eq!(c[7].y + c[7].h, all.height);
    }

    #[test]
    fn a_chosen_chat_is_brought_on_the_screen_and_a_seen_one_stays() {
        let place = |y| Place {
            x: 0.0,
            y,
            w: 100.0,
            h: 380.0,
        };
        assert_eq!(place(8.0).reveal(300.0, 900.0, 8.0), 0.0);
        assert_eq!(place(404.0).reveal(100.0, 900.0, 8.0), 100.0);
        assert_eq!(place(796.0).reveal(0.0, 900.0, 8.0), 284.0);
        assert_eq!(place(796.0).reveal(0.0, 300.0, 8.0), 788.0);
    }

    #[test]
    fn a_narrow_window_has_fewer_columns() {
        assert!(places(4, 942.0, 900.0, 8.0).chats[2].y > 8.0);
        let one = places(3, 362.0, 900.0, 8.0);
        assert!(one.chats.windows(2).all(|c| c[0].x == c[1].x));
    }

    #[test]
    fn chats_that_do_not_fit_keep_their_least_height() {
        let all = places(10, 1742.0, 1000.0, 8.0);
        assert!(all.height > 1000.0);
        assert!(all.chats.iter().all(|c| c.x + c.w <= 1734.0));
        assert!(all.chats.iter().all(|c| c.h >= LEAST_H));
        assert_eq!(all.height, 8.0 + 4.0 * 388.0);
    }
}
