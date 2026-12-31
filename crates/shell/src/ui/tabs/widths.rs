//! Fit the strip once. A short neighbour lends space to a longer title,
//! first for the chat name, then its folder, then ordinary padding.

use super::chip::{CHIP_GAP, CHIP_W};
use super::chip_action::RESERVED;
use super::chip_style::{MAX_PULL, MIN_CHROME, SIZE};
use super::names::TabNames;
use gpui::{FontWeight, Window};
use kamin_model::Session;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Space {
    pub(crate) width: f32,
    pub(crate) text: f32,
}

#[derive(Clone, Copy)]
struct Demand {
    name: f32,
    suffix: f32,
    plug: bool,
}

fn demand(tab: &Session, names: &TabNames<'_>, mut measure: impl FnMut(&str) -> f32) -> Demand {
    let title = names.title(tab);
    Demand {
        name: measure(title.name),
        suffix: title
            .folder
            .map_or(0., |folder| measure(&format!(" · {folder}"))),
        plug: tab.open,
    }
}

fn measure(text: &str, window: &mut Window) -> f32 {
    crate::ui::text_fit::measure_as(text, SIZE, FontWeight::NORMAL, window).ceil()
}

impl Space {
    /// A chat from overflow borrows the last slot. Only the label and its
    /// padding change, even when its title is longer than the old one.
    pub(crate) fn retitle(&mut self, tab: &Session, names: &TabNames<'_>, window: &mut Window) {
        let title = demand(tab, names, |text| measure(text, window));
        self.text = title.name + title.suffix;
    }
}

pub(crate) fn fit(
    row: f32,
    tabs: &[&Session],
    names: &TabNames<'_>,
    window: &mut Window,
) -> Vec<Space> {
    measured(row, tabs, names, |text| measure(text, window))
}

fn measured(
    row: f32,
    tabs: &[&Session],
    names: &TabNames<'_>,
    mut measure: impl FnMut(&str) -> f32,
) -> Vec<Space> {
    let titles: Vec<_> = tabs
        .iter()
        .map(|tab| demand(tab, names, &mut measure))
        .collect();
    distribute(row, &titles)
}

fn distribute(row: f32, titles: &[Demand]) -> Vec<Space> {
    if titles.is_empty() {
        return Vec::new();
    }
    let budget = row.floor() - titles.len() as f32 * CHIP_GAP;
    // Compute minimums, not preferred spacing. Insets restore the full
    // gap whenever the measured title fits. A single awake chat should
    // not steal those pixels from its sleeping neighbours.
    let chrome = |t: &Demand| MIN_CHROME + if t.plug { RESERVED - MAX_PULL } else { 0. };
    let names = titles.iter().map(|t| chrome(t) + t.name).sum::<f32>();
    let labels = names + titles.iter().map(|t| t.suffix).sum::<f32>();
    // A common level, limited by each title's needs. When all labels
    // fit, spare space restores equal tabs (up to their normal width).
    // Otherwise sacrifice the folder suffix before any chat name.
    let bounds = |t: &Demand| {
        let name = chrome(t) + t.name;
        let label = name + t.suffix;
        if budget >= labels {
            (label, CHIP_W.max(label))
        } else if budget >= names {
            (name, label)
        } else {
            (chrome(t), name)
        }
    };
    let width = |t: &Demand, level: f32| {
        let (low, high) = bounds(t);
        level.clamp(low, high)
    };
    let mut low = 0.;
    let mut high = budget;
    while low < high {
        let mid = low + ((high - low) / 2.).ceil();
        if titles.iter().map(|t| width(t, mid)).sum::<f32>() <= budget {
            low = mid;
        } else {
            high = mid - 1.;
        }
    }
    // Allocate any last whole pixels in strip order, independently of selection.
    let mut extra = budget - titles.iter().map(|t| width(t, low)).sum::<f32>();
    titles
        .iter()
        .map(|t| {
            let mut w = width(t, low);
            if extra > 0. && width(t, low + 1.) > w {
                w += 1.;
                extra -= 1.;
            }
            Space {
                width: w,
                text: t.name + t.suffix,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::chip::CHIP_MIN_W;
    use super::*;

    #[test]
    fn every_tab_keeps_its_edges_when_the_active_chat_changes() {
        let chats: Vec<_> = ["Alpha", "Session 3", "Session 3", "A much longer title"]
            .iter()
            .enumerate()
            .map(|(i, name)| {
                serde_json::json!({
                    "id":i.to_string(), "projectId":"", "name":name,
                    "open":true, "pinned":i==0, "createdAt":i, "lastOpened":i
                })
            })
            .collect();
        let mut snap: kamin_model::SessionsSnapshot = serde_json::from_value(serde_json::json!({
            "projects":[], "sessions":chats
        }))
        .unwrap();
        let layout = |snapshot: &kamin_model::SessionsSnapshot, width| {
            let tabs = crate::ui::session_tabs::ordered_chips(&snapshot.sessions, &[]);
            measured(width, &tabs, &TabNames::new(snapshot), |s| {
                s.chars().count() as f32 * 8.
            })
        };
        for width in [536., 700., 950.] {
            let expected = layout(&snap, width);
            assert_eq!(expected.len(), 4);
            for i in 0..4 {
                snap.active_session_id = Some(i.to_string());
                assert_eq!(layout(&snap, width), expected);
            }
        }
    }

    #[test]
    fn duplicate_names_borrow_only_the_room_they_need() {
        let mut tabs = [Demand {
            name: 65.,
            suffix: 0.,
            plug: true,
        }; 8];
        tabs[0].suffix = 45.;
        tabs[1].suffix = 49.;
        let budget = (CHIP_MIN_W + CHIP_GAP) * 8. + 65.;
        let widths = distribute(budget, &tabs);
        assert!(widths.iter().map(|w| w.width + CHIP_GAP).sum::<f32>() <= budget);
        for w in widths {
            assert!(w.width >= MIN_CHROME + w.text + RESERVED - MAX_PULL);
        }
    }

    #[test]
    fn long_folders_do_not_displace_the_name_or_take_all_spare_room() {
        let mut tabs = [Demand {
            name: 72.,
            suffix: 240.,
            plug: false,
        }; 8];
        tabs[1].plug = true;
        tabs[3].suffix = 0.;
        let widths = distribute((CHIP_MIN_W + CHIP_GAP) * 8., &tabs);
        for (tab, w) in tabs.iter().zip(&widths) {
            let available = w.width - MIN_CHROME - if tab.plug { RESERVED - MAX_PULL } else { 0. };
            assert!(available >= tab.name);
        }
        assert!((widths[0].width - widths[1].width).abs() <= 1.);
        assert_eq!(widths[3].width, MIN_CHROME + tabs[3].name);
    }

    #[test]
    fn equal_names_share_room_and_selection_does_not_change_the_count() {
        for count in 1..=20 {
            for extra in [0., 1.5, 50., 999.] {
                let row = count as f32 * (CHIP_MIN_W + CHIP_GAP) + extra;
                for plug in [false, true] {
                    let mut tabs = vec![
                        Demand {
                            name: 65.,
                            suffix: 0.,
                            plug: false
                        };
                        count
                    ];
                    tabs[0].plug = plug;
                    let widths = distribute(row, &tabs);
                    let base = widths[0].width;
                    assert!(widths[1..].iter().all(|w| (base - w.width).abs() <= 1.));
                    assert!(widths.iter().map(|w| w.width + CHIP_GAP).sum::<f32>() <= row);
                }
            }
        }
    }
}
