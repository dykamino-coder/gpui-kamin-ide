//! Fit the strip once. A short neighbour lends space to a longer title,
//! first for the chat name, then its folder, then ordinary padding.

use super::chip::{CHIP_GAP, CHIP_W};
use super::chip_action::RESERVED;
use super::chip_style::{MIN_CHROME, SIZE};
use super::names::Title;
use gpui::{FontWeight, Window};

#[derive(Clone, Copy)]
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

pub(crate) fn fit<'a>(
    row: f32,
    tabs: impl Iterator<Item = (Title<'a>, bool)>,
    window: &mut Window,
) -> Vec<Space> {
    let mut measure =
        |text: &str| crate::ui::text_fit::measure_as(text, SIZE, FontWeight::NORMAL, window).ceil();
    let titles: Vec<_> = tabs
        .map(|(title, plug)| Demand {
            name: measure(title.name),
            suffix: title
                .folder
                .map_or(0., |folder| measure(&format!(" · {folder}"))),
            plug,
        })
        .collect();
    distribute(row, &titles)
}

fn distribute(row: f32, titles: &[Demand]) -> Vec<Space> {
    if titles.is_empty() {
        return Vec::new();
    }
    let mut budget = row.floor();
    let mut names = 0.;
    let mut labels = 0.;
    for t in titles {
        budget -= CHIP_GAP + if t.plug { RESERVED } else { 0. };
        names += MIN_CHROME + t.name;
        labels += MIN_CHROME + t.name + t.suffix;
    }
    // A common level, limited by each title's needs. When all labels
    // fit, spare space restores equal tabs (up to their normal width).
    // Otherwise sacrifice the folder suffix before any chat name.
    let bounds = |t: &Demand| {
        let name = MIN_CHROME + t.name;
        let label = name + t.suffix;
        if budget >= labels {
            (label, CHIP_W.max(label))
        } else if budget >= names {
            (name, label)
        } else {
            (MIN_CHROME, name)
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
                width: w + if t.plug { RESERVED } else { 0. },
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
    fn duplicate_names_borrow_only_the_room_they_need() {
        let mut tabs = [Demand {
            name: 72.,
            suffix: 0.,
            plug: false,
        }; 8];
        tabs[0].suffix = 45.;
        tabs[1].suffix = 49.;
        let budget = (CHIP_MIN_W + CHIP_GAP) * 8.;
        for chosen in 0..tabs.len() {
            tabs[chosen].plug = true;
            let widths = distribute(budget, &tabs);
            assert!(widths.iter().map(|w| w.width + CHIP_GAP).sum::<f32>() <= budget);
            for (tab, w) in tabs.iter().zip(widths) {
                let need = MIN_CHROME + w.text + if tab.plug { RESERVED } else { 0. };
                assert!(w.width >= need);
            }
            tabs[chosen].plug = false;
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
            let available = w.width - MIN_CHROME - if tab.plug { RESERVED } else { 0. };
            assert!(available >= tab.name);
        }
        assert!((widths[0].width - widths[1].width + RESERVED).abs() <= 1.);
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
                    let base = widths[0].width - if plug { RESERVED } else { 0. };
                    assert!(widths[1..].iter().all(|w| (base - w.width).abs() <= 1.));
                    assert!(widths.iter().map(|w| w.width + CHIP_GAP).sum::<f32>() <= row);
                }
            }
        }
    }
}
