//! The sign of a wait: a small ball of dots that turns over the ground of a panel.
//! Nothing else moves and nothing is said, but for one line in a chat that takes
//! long. The page of the panel draws the same one (`Orb.tsx`) when it takes over.
//!
//! The ball is a view of its own (`ui::ticking`): a step draws its pictures and not
//! the window. All balls, also those of the pages, go by the clock of the day.

mod kept;
mod net;
mod said;

use crate::colors::{rgba, tint};
use crate::host::webview_documents::{CHAT_VIEW_ID, chat_of};
use gpui::prelude::*;
use gpui::{Bounds, Context, Pixels, Rgba, Subscription, Window, canvas, point, px, size};
use kamin_metrics as m;
use net::{Ball, LARGE, SMALL, STEPS};
pub(crate) use said::{block, repeat, silent};
use std::time::{Duration, Instant};

/// How long one picture stands. More of them cost more than the sign is worth.
pub(super) const STEP_MS: u64 = 70;
/// In a panel lower than this the chat has the small ball.
pub(super) const LOW_PANEL: f32 = 420.0;
/// A wait that lasts longer than this is named in a chat.
pub(crate) const LONG: Duration = Duration::from_secs(3);
/// `--motion-slow`
const COMES: Duration = Duration::from_millis(250);
const SAID: &str = "Connecting…";
const SAID_GAP: f32 = 10.0;
const SAID_LINE: f32 = 20.0;

/// Whose panel it is.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Panel {
    Chat,
    /// Until the extension is there, the place of its page begins under the head of
    /// the panel; the page will have that head in it.
    ChatToCome,
    Other,
}

impl Panel {
    fn of(view: &str) -> Self {
        match view {
            "claudeBridge" => Self::ChatToCome,
            CHAT_VIEW_ID => Self::Chat,
            // A card of Zen, also one that shows its console.
            _ if chat_of(view).is_some() => Self::Chat,
            _ => Self::Other,
        }
    }

    /// The sign of a panel whose place for the page is `area`.
    fn place(self, area: Bounds<Pixels>, scale: f32) -> (&'static Ball, Bounds<Pixels>) {
        let head = if self == Self::ChatToCome {
            m::PANEL_HEAD
        } else {
            0.0
        };
        // A page has whole points for its size and begins on a whole point of the
        // screen (`web::element_paint`): counted otherwise the sign would step aside.
        let wide = f32::from(area.size.width).round();
        let high = (f32::from(area.size.height) + head).round();
        let (ball, foot) = match self {
            Self::Other => (&SMALL, 0.0),
            _ if high < LOW_PANEL => (&SMALL, m::WAIT_FOOT),
            _ => (&LARGE, m::WAIT_FOOT),
        };
        let side = (ball.size * scale).round() / scale;
        // A panel begins on a whole point; without its head it can come out just above.
        let lost = if head > 0.0 { 0.01 } else { 0.0 };
        // A half goes down on both sides, whatever is lost in counting.
        let whole = |from: f32, at: f32| {
            px(((from * scale + lost).floor() + (at * scale + 0.45).floor()) / scale)
        };
        let at = point(
            whole(f32::from(area.left()), (wide - side) / 2.0),
            whole(f32::from(area.top()) - head, (high - foot - side) / 2.0),
        );
        (ball, Bounds::new(at, size(px(side), px(side))))
    }
}

struct Orb {
    panel: Panel,
    /// The line comes under it when the wait is long.
    says: bool,
    since: Instant,
    ink: Rgba,
    /// It is drawn over its parent and does not fade with it.
    shown: f32,
    /// Takes the pictures along when the sign goes.
    gone: Option<Subscription>,
}

/// The sign over the whole place of the page `view`, `waited` after the wait began.
pub(crate) fn orb(view: &str, waited: Duration, shown: f32) -> impl IntoElement {
    let panel = Panel::of(view);
    let says = panel != Panel::Other && !said::is_silent(view);
    let now = Instant::now();
    let since = now.checked_sub(waited).unwrap_or(now);
    // That of the page, also where the program has another one on the picture.
    let ink = rgba(kamin_theme::current_palette().text_secondary);
    super::ticking::alone(
        gpui::SharedString::from(format!("orb-{view}")),
        move || Orb {
            panel,
            says,
            since,
            ink,
            shown,
            gone: None,
        },
        move |orb| {
            (orb.panel, orb.says) = (panel, says);
            (orb.since, orb.ink, orb.shown) = (since, ink, shown);
        },
    )
    .absolute()
    .inset_0()
}

/// The page stands still then as well (`lib/orb-turn.ts`).
fn stands() -> bool {
    crate::win_integration::stands_still() || crate::web::software_render()
}

impl Render for Orb {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.gone.get_or_insert_with(|| {
            kept::sign_comes();
            cx.on_release(|_, cx| kept::sign_goes(cx))
        });
        let (step, seen) = if stands() {
            (0, 1.0)
        } else {
            let step = super::anim_tick::day_step_for_view(cx.entity_id(), STEP_MS) % STEPS;
            let age = self.since.elapsed().saturating_sub(m::WAIT_QUIET);
            (step, age.div_duration_f32(COMES).min(1.0))
        };
        let (panel, ink) = (self.panel, self.ink);
        let said = self.says && self.since.elapsed() >= LONG;
        canvas(
            |_, _, _| (),
            move |area, (), window, cx| {
                let scale = window.scale_factor();
                let (ball, place) = panel.place(area, scale);
                let side = (f32::from(place.size.width) * scale).round() as usize;
                let picture = kept::picture(ball, side, ink, step);
                let painted =
                    window.paint_image(place, place, Default::default(), picture, 0, false);
                if let Err(error) = painted {
                    log::warn!("the sign of a wait: {error:#}");
                }
                if said {
                    say(place, ink, window, cx);
                }
            },
        )
        .size_full()
        .opacity(seen * self.shown)
    }
}

/// The point of the screen under the letters, where Chromium has it: the line of the
/// page is a picture that begins on a whole point, and letters have whole heights.
fn said_base(bottom: f32, ascent: f32, descent: f32, scale: f32) -> f32 {
    let top = ((bottom + SAID_GAP) * scale).round();
    let (ascent, descent) = (ascent.round(), descent.round());
    let under = ((SAID_LINE - ascent - descent) / 2.0).floor() + ascent;
    (top + under * scale - 0.5).ceil()
}

fn say(sign: Bounds<Pixels>, ink: Rgba, window: &mut Window, cx: &mut gpui::App) {
    let mut run = window.text_style().to_run(SAID.len());
    run.color = tint(ink, ink.a).into();
    let line = window
        .text_system()
        .shape_line(SAID.into(), px(m::FS_SM), &[run], None);
    let (ascent, descent) = (f32::from(line.ascent), f32::from(line.descent));
    let scale = window.scale_factor();
    let base = said_base(f32::from(sign.bottom()), ascent, descent, scale);
    // `paint` adds these to what it is given, and then goes down to a whole point.
    let above = (SAID_LINE - ascent - descent) / 2.0 + ascent;
    let at = point(
        sign.center().x - line.width / 2.0,
        px((base + 0.1) / scale - above),
    );
    let painted = line.paint(at, px(SAID_LINE), gpui::TextAlign::Left, None, window, cx);
    if let Err(error) = painted {
        log::warn!("the line under the sign of a wait: {error:#}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(top: f32, high: f32) -> Bounds<Pixels> {
        Bounds::new(point(px(10.0), px(top)), size(px(600.0), px(high)))
    }

    #[test]
    fn the_sign_of_a_chat_stays_in_its_place_when_the_extension_comes() {
        for high in [900.0, 400.0] {
            let whole = Panel::Chat.place(area(0.0, high), 1.5).1;
            let under = area(m::PANEL_HEAD, high - m::PANEL_HEAD);
            assert_eq!(Panel::ChatToCome.place(under, 1.5).1, whole);
        }
        // 113 points of the screen, and a little less after the head is taken away.
        let (top, head) = (113.0 / 1.5, m::PANEL_HEAD);
        let whole = Panel::Chat.place(area(top + 1e-5, 780.0), 1.5).1;
        let under = area(top + head - 1e-5, 780.0 - head);
        assert_eq!(Panel::ChatToCome.place(under, 1.5).1, whole);
    }

    #[test]
    fn a_sign_stands_where_the_page_has_it_in_a_panel_of_any_size() {
        let at = |left: f32, wide: f32, scale| {
            let area = Bounds::new(point(px(left), px(0.0)), size(px(wide), px(900.0)));
            f32::from(Panel::Chat.place(area, scale).1.left()) * scale
        };
        // The page begins at 505 of the screen and is 432 points wide.
        assert_eq!(at(404.2, 431.6, 1.25), 505.0 + 232.0);
        // 201.5 points from its edge: a half goes down.
        assert_eq!(at(0.0, 463.0, 1.0), 201.0);
    }

    #[test]
    fn the_line_under_the_sign_is_as_high_as_that_of_the_page() {
        // Measured on pictures of the page: Geist of 14 points.
        for (scale, base) in [(1.0, 25.0), (1.25, 32.0), (1.5, 37.0)] {
            assert_eq!(said_base(0.0, 14.07, 4.13, scale), base, "{scale}");
        }
    }

    #[test]
    fn a_card_of_zen_has_the_sign_of_a_chat() {
        assert_eq!(Panel::of("claudeBridgeChat.one"), Panel::Chat);
        assert_eq!(Panel::of("claudeBridgeConsoleView"), Panel::Other);
    }

    #[test]
    fn a_low_chat_has_the_small_sign_as_the_page_of_it_has() {
        let size = |high| f32::from(Panel::Chat.place(area(0.0, high), 1.0).1.size.width);
        assert_eq!([size(LOW_PANEL), size(LOW_PANEL - 1.0)], [60.0, 24.0]);
    }

    #[test]
    fn the_sign_stands_on_whole_points_of_the_screen() {
        for scale in [1.0, 1.25, 1.5, 1.75] {
            for panel in [Panel::Chat, Panel::Other] {
                let place = panel.place(area(33.0, 777.0), scale).1;
                for at in [place.left(), place.top(), place.size.width] {
                    let at = f32::from(at) * scale;
                    assert!((at - at.round()).abs() < 1e-3, "{at} at {scale}");
                }
            }
        }
    }
}
