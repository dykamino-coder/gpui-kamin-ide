//! Producer timestamps must include expensive work, not just its submission.

use super::{
    record_origin_tests::{frame, stop, summary},
    record_tests::{draw, open, read},
};
use crate::{
    hud::record::JOURNAL,
    origin::{Origin, Source, WORK},
};
use gpui::{Modifiers, ScrollDelta, ScrollWheelEvent, TestAppContext, point, px, size};
use std::time::{Duration, Instant};

#[gpui::test]
fn every_action_producer_starts_before_its_expensive_work(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let directory = std::env::temp_dir().join(format!("kamin-start-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    let html = directory.join("page.html");
    std::fs::write(&html, "<style>body{margin:0;height:3000px}a{display:block;height:80px}a:hover{color:red}</style><a>link</a>").unwrap();
    for site in ["resize", "open", "reload", "pointer", "wheel", "key"] {
        let (view, cx, _) = open(cx);
        cx.update(|window, cx| view.update(cx, |v, cx| v.open(html.clone(), window, cx)));
        let position = if site == "wheel" {
            point(px(20.), px(250.))
        } else {
            point(px(0.), px(0.))
        };
        cx.simulate_mouse_move(position, None, Modifiers::default());
        frame(cx);
        frame(cx);
        frame(cx);
        WORK.with(|w| *w.borrow_mut() = Some((site, Instant::now(), Duration::ZERO)));
        match site {
            "resize" => cx.simulate_resize(size(px(1100.), px(700.))),
            "open" => {
                cx.update(|window, cx| view.update(cx, |v, cx| v.open(html.clone(), window, cx)))
            }
            "reload" => cx.update(|window, cx| {
                view.update(cx, |v, cx| {
                    v.reload_started(
                        crate::origin::ActionStart::new(Origin::Autonomous(Source::Timer)),
                        window,
                        cx,
                    )
                })
            }),
            "pointer" => {
                cx.simulate_mouse_move(point(px(20.), px(120.)), None, Modifiers::default())
            }
            "wheel" => cx.simulate_event(ScrollWheelEvent {
                position: point(px(20.), px(250.)),
                delta: ScrollDelta::Pixels(point(px(0.), px(-100.))),
                ..Default::default()
            }),
            "key" => cx.simulate_keystrokes("f3"),
            _ => unreachable!(),
        }
        let (_, began, elapsed) = WORK.with(|w| w.borrow_mut().take().unwrap());
        assert!(elapsed >= Duration::from_millis(12), "{site}");
        let before = cx.update(|_, cx| view.read(cx).hud.recorder.as_ref().unwrap().ms(began));
        frame(cx);
        let path = stop(&view, cx);
        let report = summary(&path);
        let (_, rows) = read(&path);
        let name = match site {
            "resize" => "resize",
            "open" | "reload" => "open",
            "pointer" => "move",
            "wheel" => "wheel",
            _ => "key",
        };
        let action = rows
            .iter()
            .rev()
            .find(|r| r["kind"] == "action" && r["action"] == name)
            .unwrap();
        assert!(
            action["t"].as_f64().unwrap() <= before + 0.001,
            "{site}: {action}, work began {before}"
        );
        let item = report["actions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["action"]["seq"] == action["seq"])
            .unwrap();
        let response = item["action"]["response"]["total_ms"]
            .as_f64()
            .unwrap_or_else(|| panic!("{site}: {item}"));
        assert!(
            response + 0.001 >= elapsed.as_secs_f64() * 1000.,
            "{site}: {item}"
        );
        if site == "pointer" {
            let hover = rows.iter().rev().find(|r| r["action"] == "hover").unwrap();
            assert_eq!(hover["t"], action["t"]);
            assert!(
                hover["response"]["total_ms"].as_f64().unwrap() + 0.001
                    >= elapsed.as_secs_f64() * 1000.
            );
        }
        cx.update(|_, cx| view.update(cx, |v, _| v.file_watch = None));
    }
    std::fs::remove_file(html).unwrap();
    std::fs::remove_dir(directory).unwrap();
}

#[gpui::test]
fn preset_keeps_its_owner_through_intermediate_geometry(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    for intermediate in [
        vec![],
        vec![1800.],
        vec![1800., 1700.],
        vec![1000., 2000., 1600.],
    ] {
        let (view, cx, _) = open(cx);
        cx.simulate_resize(size(px(2400.), px(700.)));
        draw(cx);
        let button = cx.debug_bounds("preset-800").unwrap().center();
        cx.simulate_click(button, Modifiers::default());
        let target = cx.update(|window, _| window.bounds().size);
        for width in intermediate {
            cx.simulate_resize(size(px(width), px(700.)));
            frame(cx);
        }
        cx.simulate_resize(target);
        frame(cx);
        let path = stop(&view, cx);
        let report = summary(&path);
        let (_, rows) = read(&path);
        let release = rows.iter().find(|r| r["action"] == "release").unwrap();
        for row in rows
            .iter()
            .filter(|r| r["action"] == "resize" && r["t"].as_f64() >= release["t"].as_f64())
        {
            assert_eq!(row["dispatch_id"], release["dispatch_id"], "{row}");
            let items: Vec<_> = report["actions"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|i| {
                    i["action"]["seq"] == release["seq"] || i["action"]["seq"] == row["seq"]
                })
                .collect();
            assert_eq!(items[0]["series_from_ns"], items[1]["series_from_ns"]);
            assert_eq!(items[0]["series_frames"], items[1]["series_frames"]);
        }
    }
}
