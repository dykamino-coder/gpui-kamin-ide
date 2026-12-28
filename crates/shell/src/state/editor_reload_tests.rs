//! Reload the same tab through real GPUI tasks, with edits between frames.
use super::*;
use crate::state::model::RootView;
use std::time::{Duration, Instant};

fn frame(root: &Entity<RootView>, cx: &mut VisualTestContext) -> Duration {
    cx.update(|window, cx| {
        root.update(cx, |r, cx| {
            let start = Instant::now();
            r.frame_editor_reload(window, cx);
            start.elapsed()
        })
    })
}

fn fixture(cx: &mut VisualTestContext, name: &str) -> (Entity<RootView>, String) {
    let (tx, _) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let dir = crate::test_temp::dir(name);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("test.txt").to_str().unwrap().to_owned();
    let t = tab(&path, "original", cx);
    root.update(cx, |r, _| {
        r.ed.editor_tabs_session = Some("a".into());
        r.ed.pending_reload.push(path.clone());
        r.ed.editor_tabs.push(t);
    });
    (root, path)
}

#[gpui::test]
fn failed_reload_retains_text_and_allows_retry(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (root, path) = fixture(cx, "missing-reload");
    frame(&root, cx);
    cx.run_until_parked();
    frame(&root, cx);
    root.update(cx, |r, cx| {
        let t = &r.ed.editor_tabs[0];
        assert!(t.reload_error.is_some());
        assert_eq!(t.input.read(cx).text().to_string(), "original");
        r.ed.pending_reload.push(path.clone());
    });
    std::fs::write(&path, "retry\r\n").unwrap();
    frame(&root, cx);
    cx.run_until_parked();
    frame(&root, cx);
    root.update(cx, |r, cx| {
        let t = &r.ed.editor_tabs[0];
        assert!(t.reload_error.is_none());
        assert!(t.base.is_some());
        assert_eq!(t.input.read(cx).text().to_string(), "retry\r\n");
        assert_eq!(t.eol, "CRLF");
    });
}

#[gpui::test]
fn pending_reload_cannot_overwrite_a_newer_buffer(cx: &mut TestAppContext) {
    let cx = window(cx);
    for scenario in 0..4 {
        let (root, path) = fixture(cx, &format!("stale-reload-{scenario}"));
        std::fs::write(&path, "disk").unwrap();
        frame(&root, cx);
        cx.run_until_parked();
        let replacement = tab(&path, "original", cx);
        root.update(cx, |r, _| {
            let ed = &mut r.ed;
            match scenario {
                0 => ed.editor_tabs[0].edit_revision += 1,
                1 => ed.editor_tabs[0].dirty = true,
                2 => ed.editor_tabs[0] = replacement,
                _ => ed.pending_reload.push(path.clone()),
            }
        });
        frame(&root, cx);
        root.update(cx, |r, cx| {
            let t = &r.ed.editor_tabs[0];
            assert_eq!(
                t.input.read(cx).text().to_string(),
                "original",
                "scenario {scenario}"
            );
        });
    }
}

/// B is active and has unsaved text. A and C keep the same file open, clean and
/// edited. Extensions read the file from A or C once B closes it.
#[gpui::test]
fn a_disk_change_reaches_the_clean_tabs_of_inactive_sessions(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (root, path) = fixture(cx, "inactive-reload");
    std::fs::write(&path, "saved\r\n").unwrap();
    let (clean, mut edited) = (tab(&path, "original", cx), tab(&path, "unsaved", cx));
    edited.dirty = true;
    root.update(cx, |r, cx| {
        r.ed.pending_reload.clear();
        r.ed.editor_tabs[0].dirty = true;
        for (id, tab) in [("A", clean), ("C", edited)] {
            r.ed.editor_tabs_stash.insert(id.into(), (vec![tab], 0));
        }
        let change = crate::events::EdEvent::FilesChanged(vec![path.clone()]);
        r.apply(crate::host_link::ShellEvent::Ed(change), cx);
    });
    frame(&root, cx);
    // The session switch in the middle of the read does not lose the answer.
    root.update(cx, |r, _| {
        let active = std::mem::take(&mut r.ed.editor_tabs);
        r.ed.editor_tabs = r.ed.editor_tabs_stash.remove("A").unwrap().0;
        r.ed.editor_tabs_stash.insert("a".into(), (active, 0));
        r.ed.editor_tabs_session = Some("A".into());
    });
    cx.run_until_parked();
    frame(&root, cx);
    root.update(cx, |r, cx| {
        let text = |t: &EditorTab| t.input.read(cx).text().to_string();
        let clean = &r.ed.editor_tabs[0];
        assert_eq!((text(clean).as_str(), clean.eol), ("saved\r\n", "CRLF"));
        assert!(clean.base.is_some() && !clean.dirty);
        for (id, kept) in [("a", "original"), ("C", "unsaved")] {
            let tab = &r.ed.editor_tabs_stash[id].0[0];
            assert_eq!(text(tab), kept);
            assert!(tab.dirty);
        }
    });
}

#[gpui::test]
fn unchanged_preview_keeps_scroll_and_read_only_base(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (root, path) = fixture(cx, "preview-reload");
    std::fs::write(&path, "x".repeat(2_000_001)).unwrap();
    for i in 0..2 {
        frame(&root, cx);
        cx.run_until_parked();
        frame(&root, cx);
        root.update(cx, |r, cx| {
            let t = &r.ed.editor_tabs[0];
            let input = t.input.read(cx);
            assert!(t.base.is_none());
            assert_eq!(input.text().len(), 2_000_000 + "\n\n… (truncated)".len());
            if i == 0 {
                input
                    .scroll_handle
                    .set_offset(gpui::point(gpui::px(0.), gpui::px(-20.)));
                r.ed.pending_reload.push(path.clone());
            } else {
                assert_eq!(input.scroll_handle.offset().y, gpui::px(-20.));
            }
        });
    }
}

/// Draws the root's frame work inside a real frame of the window.
struct Drawn(Entity<RootView>);

impl gpui::Render for Drawn {
    fn render(
        &mut self,
        window: &mut gpui::Window,
        cx: &mut gpui::Context<Self>,
    ) -> impl gpui::IntoElement {
        self.0.update(cx, |r, cx| r.frame_editor_reload(window, cx));
        gpui::div()
    }
}

#[gpui::test]
fn files_read_together_all_reach_the_screen_without_another_event(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (root, first) = fixture(cx, "together-reload");
    let second = format!("{first}-2");
    let other = tab(&second, "original", cx);
    root.update(cx, |r, _| {
        r.ed.pending_reload.push(second.clone());
        r.ed.editor_tabs.push(other);
    });
    for path in [&first, &second] {
        std::fs::write(path, "changed").unwrap();
    }
    // Both reads are over before the next frame: it takes one of them.
    frame(&root, cx);
    cx.run_until_parked();
    cx.update(|window, cx| {
        window.replace_root(cx, |_, _| Drawn(root.clone()));
    });
    cx.run_until_parked();
    root.update(cx, |r, cx| {
        for tab in &r.ed.editor_tabs {
            assert_eq!(
                tab.input.read(cx).text().to_string(),
                "changed",
                "{}",
                tab.path
            );
        }
    });
}

#[gpui::test]
fn editor_perf_reload(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (root, path) = fixture(cx, "after-reload");
    let content = "x".repeat(2_000_000);
    root.update(cx, |r, _| {
        r.ed.editor_tabs.clear();
        r.ed.pending_reload.clear();
    });
    for i in 0..12 {
        let p = format!("{path}-{i}");
        std::fs::write(&p, &content).unwrap();
        let mut t = tab(&p, "", cx);
        t.base = crate::editor_file::read(&p).unwrap().base;
        root.update(cx, |r, _| {
            r.ed.pending_reload.push(p);
            r.ed.editor_tabs.push(t);
        });
    }
    let mut elapsed = frame(&root, cx);
    root.update(cx, |r, _| assert_eq!(r.ed.pending_reload.len(), 10));
    for _ in 0..12 {
        cx.run_until_parked();
        elapsed += frame(&root, cx);
    }
    root.update(cx, |r, _| assert!(r.ed.pending_reload.is_empty()));
    eprintln!("editor perf reload 12 unchanged {elapsed:?}");
}

#[gpui::test]
fn watch_gap_retries_visible_queries_and_only_rechecks_clean_editors(cx: &mut TestAppContext) {
    use crate::{events::CzEvent, host_link::ShellEvent};
    use gpui_component::input::InputState;
    let cx = window(cx);
    let (root, path) = fixture(cx, "watch-gap");
    let mut dirty = tab("C:/other.txt", "unsaved", cx);
    dirty.dirty = true;
    cx.update(|window, cx| {
        let input = cx.new(|cx| {
            let mut query = InputState::new(window, cx);
            query.set_value("needle", window, cx);
            query
        });
        root.update(cx, |r, cx| {
            r.workspace = Some("C:/project".into());
            r.ed.editor_tabs.push(dirty);
            r.ed.pending_reload.clear();
            r.sov.fif_open = true;
            r.sov.begin_find("needle");
            r.sov.fif_busy = false;
            r.sov.fif_active = 1;
            r.sov.qo_active = 1;
            r.sov.fif_input = Some(input.clone());
            r.sov.quickopen_open = true;
            r.sov.quickopen_input = Some(input);
            let before = (r.sov.fif_gen, r.sov.qo_gen);
            let status = |folder: Option<String>| {
                ShellEvent::Cz(CzEvent::IndexStatus(
                    false,
                    folder.as_ref().map(|_| 7),
                    folder,
                ))
            };
            r.apply(status(None), cx);
            r.apply(status(Some("C:/old".into())), cx);
            assert_eq!((r.sov.fif_gen, r.sov.qo_gen), before);
            assert!(r.ed.pending_reload.is_empty());
            r.apply(status(Some("C:/project".into())), cx);
            assert_eq!(r.sov.fif_gen, before.0 + 1);
            assert_eq!(r.sov.qo_gen, before.1 + 1);
            assert!(r.sov.fif_busy);
            assert_eq!((r.sov.fif_active, r.sov.qo_active), (1, 1));
            assert!(!r.sov.can_activate_find(before.0));
            assert_eq!(r.ed.pending_reload, vec![path]);
        });
    });
}

#[gpui::test]
fn watch_gap_late_quick_open_results_do_not_survive_close(cx: &mut TestAppContext) {
    use crate::{host_link::ShellEvent, ui::quick_open::FileHit};
    let cx = window(cx);
    let (root, _) = fixture(cx, "watch-closed");
    root.update(cx, |r, cx| {
        r.sov.quickopen_open = true;
        let old = r.sov.qo_gen;
        r.apply(ShellEvent::CloseQuickOpen, cx);
        r.apply(
            ShellEvent::QuickOpenResults(
                old,
                vec![FileHit {
                    abs: "a".into(),
                    rel: "a".into(),
                }],
            ),
            cx,
        );
        assert!(r.sov.quickopen_results.is_empty());
    });
}
