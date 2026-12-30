use super::*;

#[test]
fn a_chat_counts_as_seen_when_half_of_what_fits_is_on_the_screen() {
    let at = |y, h| Place {
        x: 0.0,
        y,
        w: 400.0,
        h,
    };
    assert!(at(0.0, 400.0).seen(150.0, 1000.0));
    assert!(!at(0.0, 400.0).seen(250.0, 1000.0));
    assert!(at(900.0, 1500.0).seen(400.0, 1000.0));
    assert!(!at(1200.0, 1500.0).seen(400.0, 1000.0));
}

#[test]
fn only_one_row_sleeps_behind_the_canvas_and_ten_across_modes() {
    let mut zen = Zen {
        budget: super::super::budget::Budget::Small,
        ..Zen::default()
    };
    let ids = |start: usize| {
        (start..start + 12)
            .map(|i| chat_view_of(&i.to_string()))
            .collect()
    };
    zen.all = (0..45).map(|i| chat_view_of(&i.to_string())).collect();
    zen.stand = (0..45)
        .map(|i| {
            (
                i.to_string(),
                Place {
                    x: 0.,
                    y: i as f32,
                    w: 1.,
                    h: 1.,
                },
            )
        })
        .collect();
    zen.scroll_pages(ids(0));
    zen.scroll_pages(ids(12));
    assert_eq!(
        zen.retained(true, None),
        [11, 10, 9].map(|i| chat_view_of(&i.to_string()))
    );
    zen.scroll_pages(ids(0));
    assert_eq!(
        zen.retained(true, None),
        [12, 13, 14].map(|i| chat_view_of(&i.to_string()))
    );
    assert_eq!(zen.retained(false, None).len(), 10);
    assert_eq!(zen.retained(false, Some("11"))[0], chat_view_of("11"));
    zen.left = Some(Instant::now() - KEEP);
    assert!(zen.retained(false, None).is_empty());
}

#[test]
fn twenty_live_chats_survive_scrolling_and_a_trip_to_the_editor() {
    let mut zen = Zen {
        budget: super::super::budget::Budget::Regular,
        ..Zen::default()
    };
    let page = |i: usize| chat_view_of(&i.to_string());
    zen.all = (0..45).map(page).collect();
    zen.stand = (0..45)
        .map(|i| {
            (
                i.to_string(),
                Place {
                    x: 0.,
                    y: i as f32,
                    w: 1.,
                    h: 1.,
                },
            )
        })
        .collect();
    for start in [0, 8, 0] {
        zen.scroll_pages((start..start + 12).map(page).collect());
    }
    let kept = zen.retained(false, Some("1"));
    assert_eq!(kept.len(), 20);
    assert!((0..20).all(|i| kept.contains(&page(i))));
    zen.scroll_pages((33..45).map(page).collect());
    assert_eq!(zen.retained(false, None).len(), 24);
    assert_eq!(zen.warm, (8..20).rev().map(page).collect::<Vec<_>>());
    zen.scroll_pages((19..31).map(page).collect());
    assert_eq!(zen.warm.len(), 12);
    assert!(zen.warm.contains(&page(18)));
    assert!(zen.warm.contains(&page(33)));
    assert!(!zen.warm.contains(&page(8)));
    assert!(!zen.warm.contains(&page(44)));
}
