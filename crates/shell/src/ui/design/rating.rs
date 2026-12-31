//! Translate the five audit fields into a short, scoped explanation.
//! A partial review is never presented as a complete component score.

use super::behavior::Behavior;
use super::readout as view;
use crate::colors::{rgba, tint};
use gpui::{AnyElement, div, prelude::*, px};
use kamin_metrics as m;
use kamin_theme::Palette;

const CHECKS: [&str; 5] = ["Consistency", "Theme", "Motion", "Speed", "Load"];
const GUIDANCE: [&str; 5] = [
    "Check custom controls",
    "Check fixed colors",
    "Check the transition",
    "Shared motion missed its timing",
    "Shared motion costs more",
];

pub(super) struct Grades([Option<f32>; 5]);

impl Grades {
    pub(super) fn parse(raw: &str) -> Self {
        let mut parts = raw.split('·');
        Self(std::array::from_fn(|_| {
            parts.next()?.split_whitespace().nth(1)?.parse().ok()
        }))
    }

    #[cfg(test)]
    pub(super) fn has_score(&self) -> bool {
        self.lowest().is_some()
    }

    #[cfg(test)]
    pub(super) fn needs_sample(&self) -> bool {
        self.0[3].is_some() || self.0[4].is_some()
    }

    fn lowest(&self) -> Option<(usize, f32)> {
        self.0
            .iter()
            .enumerate()
            .filter_map(|(i, score)| score.map(|n| (i, n)))
            .min_by(|a, b| a.1.total_cmp(&b.1))
    }

    fn message(&self, sample: &str, behavior: Behavior) -> &'static str {
        match self.lowest() {
            None => "Review pending",
            Some((3, n)) if n < 8.0 => match sample.split(';').next().unwrap_or_default() {
                "Tab to overflow · GPU" => "Hover response starts late",
                "Glide with row actions · GPU" => "Row feedback starts late",
                "Join panels" => "Uneven panel movement",
                "Bridge button colour · Design" => "Earlier colour test included a delay",
                "Bridge switch · Design" => "Earlier switch test showed uneven steps",
                "Bridge tab selection · Design" => "Measured before the tab strip changed",
                "Quiet hover · GPU" => "The quiet button responds late",
                "Return to first segment" => "Returning to the first option has a longer pause",
                "Hint · Refresh" => "The hint appears late even after the reading delay",
                _ => GUIDANCE[3],
            },
            Some((4, n)) if n < 10.0 => match behavior.key {
                _ if sample.contains("Release · Refresh") => {
                    "The Refresh button and its hint cost more in software"
                }
                _ if sample.contains("Release · Row with actions") => {
                    "Moving over rows takes more processing time than before."
                }
                "chat" => "Hover and tooltip cost more",
                "rows" | "list" => "Row hover costs more in software",
                "tools" => "Opening the menu costs more",
                "palette" => "Opening the window costs more",
                "edit" => "Higher CPU in software rendering",
                _ => "This interaction takes more processing time than before.",
            },
            Some((i, n)) if n < 10.0 => GUIDANCE[i],
            _ if self.0.iter().all(Option::is_some) => "All five checks pass",
            _ => behavior.caption,
        }
    }

    pub(super) fn summary(&self, sample: &str, behavior: Behavior, p: &Palette) -> AnyElement {
        let score = self.lowest();
        let color = match score {
            Some((_, n)) if n < 8.0 => p.accent_orange,
            Some((_, 10.0)) if self.0.iter().all(Option::is_some) => p.accent_green,
            _ => p.text_muted,
        };
        div()
            .flex()
            .flex_col()
            .items_start()
            .min_w(px(0.0))
            .gap(px(m::SPACE_1))
            .text_size(px(m::FS_XS))
            .text_color(rgba(p.text_secondary))
            .when_some(score, |el, (i, value)| {
                el.child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(m::SPACE_2))
                        .rounded(px(m::controls::BUTTON_RADIUS))
                        .bg(tint(rgba(color), 0.12))
                        .px(px(m::SPACE_2))
                        .py(px(m::SPACE_1))
                        .text_size(px(m::FS_SM))
                        .text_color(rgba(p.text_primary))
                        .child(div().size(px(m::SPACE_2)).rounded_full().bg(rgba(color)))
                        .child(format!("{}  {value}/10", CHECKS[i])),
                )
            })
            .child(self.message(sample, behavior))
            .into_any_element()
    }

    pub(super) fn next_step(&self, behavior: Behavior) -> &'static str {
        match self.lowest() {
            Some((4, n)) if n < 10. => match behavior.key {
                "tools" | "palette" => {
                    "Opening draws more frames than before. We’re testing how much of the window needs repainting."
                }
                "edit" => {
                    "The extra work shows up in software rendering. Typing and the blinking caret need separate checks."
                }
                _ => {
                    "The test includes every part that moves together. The next check is how much of the window repaints."
                }
            },
            Some((3, n)) if n < 10. => {
                "We’re checking the wait before the first change and pauses while the control moves."
            }
            Some((2, n)) if n < 10. => {
                "The movement needs to follow the same timing as related controls."
            }
            Some((1, n)) if n < 10. => "Check the remaining colors in light and dark themes.",
            Some((0, n)) if n < 10. => {
                "Check local styling and interactions against the shared control."
            }
            _ => behavior.policy,
        }
    }

    pub(super) fn details(
        &self,
        behavior: Behavior,
        color_source: &'static str,
        p: &Palette,
    ) -> AnyElement {
        view::line()
            .items_start()
            .children(
                CHECKS
                    .into_iter()
                    .zip(self.0)
                    .enumerate()
                    .map(|(i, (label, score))| {
                        let mut cell = view::stack()
                            .flex_basis(px(m::SPACE_7 * 4.))
                            .flex_grow(1.)
                            .child(view::note(p).child(label));
                        if let Some(n) = score {
                            cell = cell
                                .child(view::label(p).text_size(px(m::FS_XL)).child(n.to_string()))
                                .child(view::meter(n / 10., n >= 8., p));
                        } else {
                            let reason = if i == 1 && !color_source.is_empty() {
                                color_source
                            } else {
                                behavior.missing(i)
                            };
                            cell = cell.child(view::note(p).child(reason));
                        }
                        cell
                    }),
            )
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::Grades;

    #[test]
    fn summary_names_the_limiting_check_without_averaging_over_gaps() {
        let behavior = super::Behavior::lookup("read").unwrap();
        let x = Grades::parse("C 9 · T 10 · M – · S 2 · L –");
        assert_eq!(x.lowest(), Some((3, 2.0)));
        assert_eq!(x.message("", behavior), "Shared motion missed its timing");
        let y = Grades::parse("C 9 · T 10 · M – · S – · L –");
        assert_eq!(y.message("", behavior), "Check custom controls");
        let still = Grades::parse("C 10 · T 10 · M – · S – · L –");
        assert_eq!(still.message("", behavior), "No independent animation");
        let pass = Grades::parse("C 10 · T 10 · M 10 · S 10 · L 10");
        assert_eq!(pass.message("", behavior), "All five checks pass");
        assert_eq!(
            Grades::parse("C 8 · T 10 · M 9 · S 8.5 · L 8").message("", behavior),
            "Check custom controls"
        );
        assert_eq!(behavior.missing(3), "No timed transition");
        assert_eq!(behavior.missing(4), "No animation work");
    }
}
