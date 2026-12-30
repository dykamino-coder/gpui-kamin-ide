//! Where the notes stand: in the lower right corner, or, where a chat has the
//! place for writing there, over its feed. They stay where they came up.

/// The width of the rail at the right and the height of the status bar, with a gap.
const USUAL: Corner = Corner {
    right: 64.0,
    bottom: 42.0,
};
const GAP: f32 = 12.0;
/// A note is not measured before it is shown: one with a text and buttons.
const NOTE: f32 = 124.0;

/// The distance of the lower right corner of the stack from that of the window.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Corner {
    pub(crate) right: f32,
    pub(crate) bottom: f32,
}

/// A chat on the screen. Of its height the head and the foot are for pressing
/// and typing.
#[derive(Clone, Debug)]
pub(crate) struct Chat {
    pub(crate) view: String,
    pub(crate) x: f32,
    pub(crate) y: f32,
    pub(crate) w: f32,
    pub(crate) h: f32,
    pub(crate) head: f32,
    pub(crate) foot: f32,
}

impl Chat {
    /// Top and bottom of the feed, as far as the window shows it.
    fn feed(&self, window: [f32; 2]) -> (f32, f32) {
        let end = self.y + self.h - self.foot;
        ((self.y + self.head).max(0.0), end.min(window[1]))
    }
}

#[derive(Default)]
pub(crate) struct Stand {
    at: Option<Corner>,
    /// What the place was chosen for: the notes, and the chats with their feet.
    seen: (usize, Vec<(String, f32)>),
}

impl Stand {
    /// The place chosen last.
    pub(crate) fn last(&self) -> Corner {
        self.at.unwrap_or(USUAL)
    }

    /// Another chat on the screen, or another height for writing in one, may need
    /// another place. A chat that only moves needs none.
    pub(crate) fn corner(&mut self, notes: usize, window: [f32; 2], chats: &[Chat]) -> Corner {
        if notes == 0 {
            self.at = None;
            return USUAL;
        }
        let feet = chats.iter().map(|c| (c.view.clone(), c.foot));
        let seen = (notes, feet.collect());
        if let Some(at) = self.at
            && self.seen == seen
        {
            return at;
        }
        self.seen = seen;
        let kept = self.at.filter(|at| free(*at, notes, window, chats));
        let at = kept.unwrap_or_else(|| choose(notes, window, chats));
        *self.at.insert(at)
    }
}

/// The notes at `at` lie over no place for pressing and typing.
fn free(at: Corner, notes: usize, window: [f32; 2], chats: &[Chat]) -> bool {
    let (right, bottom) = (window[0] - at.right, window[1] - at.bottom);
    let (left, top) = (
        right - super::TOAST_MAX_W,
        bottom - NOTE * notes.min(2) as f32,
    );
    chats.iter().all(|chat| {
        let beside = chat.x >= right || chat.x + chat.w <= left;
        let (feed, foot) = chat.feed(window);
        let over = chat.y >= bottom || chat.y + chat.h <= top;
        beside || over || (top >= feed && bottom <= foot)
    })
}

fn choose(notes: usize, window: [f32; 2], chats: &[Chat]) -> Corner {
    if free(USUAL, notes, window, chats) {
        return USUAL;
    }
    // Nearest to the usual corner first.
    let mut places: Vec<Corner> = (chats.iter())
        .map(|chat| Corner {
            right: (window[0] - chat.x - chat.w + GAP).max(GAP),
            bottom: window[1] - chat.feed(window).1 + GAP,
        })
        .collect();
    places.sort_by(|a, b| (a.right + a.bottom).total_cmp(&(b.right + b.bottom)));
    let good = places.iter().find(|at| free(**at, notes, window, chats));
    good.copied().unwrap_or(USUAL)
}

#[cfg(test)]
mod tests {
    use super::*;

    const WINDOW: [f32; 2] = [2048.0, 1104.0];
    fn chat(x: f32, y: f32, foot: f32) -> Chat {
        Chat {
            view: format!("{x} {y}"),
            x,
            y,
            w: 650.0,
            h: 510.0,
            head: 56.0,
            foot,
        }
    }
    fn zen(foot: f32) -> Vec<Chat> {
        vec![
            chat(9.0, 82.0, 180.0),
            chat(670.0, 82.0, 180.0),
            chat(1330.0, 82.0, 180.0),
            chat(1330.0, 596.0, foot),
        ]
    }

    #[test]
    fn a_note_stands_over_the_feed_and_not_over_the_field() {
        let mut stand = Stand::default();
        let at = stand.corner(1, WINDOW, &zen(180.0));
        assert_eq!(at.bottom, 1104.0 - (596.0 + 510.0 - 180.0) + GAP);
        assert_eq!(at.right, 2048.0 - 1330.0 - 650.0 + GAP);
    }

    #[test]
    fn a_tall_question_sends_it_to_the_chat_above() {
        let at = Stand::default().corner(1, WINDOW, &zen(420.0));
        assert_eq!(at.bottom, 1104.0 - (82.0 + 510.0 - 180.0) + GAP);
    }

    #[test]
    fn it_leaves_its_place_only_for_a_foot_that_grows_under_it() {
        let mut stand = Stand::default();
        let first = stand.corner(1, WINDOW, &zen(180.0));
        assert_eq!(stand.corner(1, WINDOW, &zen(170.0)), first);
        assert_ne!(stand.corner(1, WINDOW, &zen(300.0)), first);
    }

    #[test]
    fn it_leaves_the_usual_corner_when_zen_puts_a_field_there() {
        let mut stand = Stand::default();
        let usual = [chat(300.0, 80.0, 180.0)];
        assert_eq!(stand.corner(1, WINDOW, &usual), USUAL);
        assert_ne!(stand.corner(1, WINDOW, &zen(180.0)), USUAL);
        assert_eq!(stand.corner(0, WINDOW, &zen(180.0)), USUAL);
    }
}
