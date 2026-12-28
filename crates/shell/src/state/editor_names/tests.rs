//! Real files and links, asked for by several names in one session.
use crate::{
    events::EdEvent,
    file_names::same_path,
    host_link::ShellEvent,
    state::{
        editor_journal::{DraftText, Entry, Sheet},
        model::RootView,
    },
};
use gpui::{AppContext as _, Entity, TestAppContext, VisualTestContext};
use smol::channel::Receiver;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

struct Blank;
impl gpui::Render for Blank {
    fn render(
        &mut self,
        _: &mut gpui::Window,
        _: &mut gpui::Context<Self>,
    ) -> impl gpui::IntoElement {
        gpui::Empty
    }
}

struct Shell {
    root: Entity<RootView>,
    rx: Receiver<ShellEvent>,
    cx: VisualTestContext,
    dir: PathBuf,
}

impl Shell {
    fn new(name: &str, cx: &mut TestAppContext) -> Self {
        cx.update(gpui_component::init);
        let (tx, rx) = smol::channel::unbounded();
        let root = cx.new(|cx| RootView::initial_state(tx, cx));
        root.update(cx, |r, _| r.ed.editor_tabs_session = Some("a".into()));
        let w =
            cx.add_window(|window, cx| gpui_component::Root::new(cx.new(|_| Blank), window, cx));
        let dir = crate::test_temp::dir(name);
        fs::create_dir_all(dir.join("real")).unwrap();
        fs::write(dir.join("real/note.txt"), "one\ntwo\nthree").unwrap();
        Self {
            root,
            rx,
            cx: VisualTestContext::from_window(*w, cx),
            dir,
        }
    }

    fn path(&self, name: &str) -> String {
        self.dir
            .join(name)
            .components()
            .collect::<PathBuf>()
            .display()
            .to_string()
    }

    /// Deliver what the readers sent and draw until nothing waits.
    fn settle(&mut self) {
        let start = std::time::Instant::now();
        while self
            .root
            .update(&mut self.cx, |r, _| !r.ed.owners.pending.is_empty())
        {
            assert!(start.elapsed().as_secs() < 30);
            while let Ok(event) = self.rx.try_recv() {
                if matches!(event, ShellEvent::Ed(_)) {
                    self.root.update(&mut self.cx, |r, cx| r.apply(event, cx));
                }
            }
            self.draw();
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        self.draw();
    }

    fn draw(&mut self) {
        let root = self.root.clone();
        self.cx
            .update(|window, cx| root.update(cx, |r, cx| r.frame_editor_open(window, cx)));
        self.cx.run_until_parked();
    }

    fn ask(&mut self, path: &str, line: u32) {
        let event = ShellEvent::Ed(EdEvent::OpenFileAt(path.into(), line));
        self.root.update(&mut self.cx, |r, cx| r.apply(event, cx));
    }

    fn open(&mut self, path: &str, line: u32) {
        self.ask(path, line);
        self.settle();
    }

    /// The open names, the shown one and the line of its cursor.
    fn tabs(&mut self) -> (Vec<String>, usize, u32) {
        self.root.update(&mut self.cx, |r, cx| {
            let ed = &r.ed;
            let line = ed.editor_tabs[ed.editor_active]
                .input
                .read(cx)
                .cursor_position()
                .line;
            let names = ed.editor_tabs.iter().map(|t| t.path.clone()).collect();
            (names, ed.editor_active, line + 1)
        })
    }

    fn restore(&mut self, tabs: Vec<Entry>) {
        self.root.update(&mut self.cx, |r, _| {
            let sheet = Sheet { active: None, tabs };
            r.ed.owners
                .journal
                .books
                .insert("a".into(), Arc::new(sheet));
            r.restore_owned("a");
        });
        self.settle();
    }
}

fn link(at: &Path, to: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(to, at).unwrap();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let made = std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .args([at, to])
            .creation_flags(0x0800_0000)
            .status();
        assert!(made.unwrap().success());
    }
}

fn unlink(at: &Path) {
    #[cfg(unix)]
    fs::remove_file(at).unwrap();
    #[cfg(windows)]
    fs::remove_dir(at).unwrap();
}

fn draft(path: &str, text: &str) -> Entry {
    Entry {
        path: path.into(),
        pinned: false,
        draft: Some((
            crate::editor_file::read(path).unwrap().base.unwrap(),
            DraftText(gpui_component::input::Rope::from_str(text)),
        )),
    }
}

/// `C:\x` of the tree and `c:\x` of an extension.
fn other_case(path: &str) -> String {
    let flip = |c: char| {
        if c.is_ascii_lowercase() {
            c.to_ascii_uppercase()
        } else {
            c.to_ascii_lowercase()
        }
    };
    let other = path[..1].chars().map(flip).chain(path[1..].chars());
    let other = other.collect::<String>().replace("note", "NOTE");
    assert!(other != path && same_path(&other, path));
    other
}

#[gpui::test]
fn a_file_moved_by_an_extension_opens_from_the_tree_in_its_own_tab(cx: &mut TestAppContext) {
    let mut shell = Shell::new("names-moved", cx);
    let (old, new) = (shell.path("real/before.txt"), shell.path("real/note.txt"));
    fs::rename(&new, &old).unwrap();
    shell.open(&old, 1);
    fs::rename(&old, &new).unwrap();
    let sent = other_case(&new);
    let moved = ShellEvent::Ed(EdEvent::PathMoved(old, sent.clone()));
    shell.root.update(&mut shell.cx, |r, cx| r.apply(moved, cx));
    shell.open(&new, 3);
    assert_eq!(shell.tabs(), (vec![sent], 0, 3));
}

#[gpui::test]
fn two_requests_in_different_case_become_one_tab(cx: &mut TestAppContext) {
    let mut shell = Shell::new("names-case", cx);
    let path = shell.path("real/note.txt");
    shell.ask(&path, 1);
    shell.ask(&other_case(&path), 2);
    shell.settle();
    assert_eq!(shell.tabs(), (vec![path], 0, 2));
}

#[gpui::test]
fn a_file_behind_a_link_opens_in_the_tab_it_already_has(cx: &mut TestAppContext) {
    let mut shell = Shell::new("names-link", cx);
    link(&shell.dir.join("link"), &shell.dir.join("real"));
    fs::write(shell.dir.join("real/other.txt"), "other").unwrap();
    let (real, linked) = (shell.path("real/note.txt"), shell.path("link/note.txt"));
    let other = shell.path("link/other.txt");
    shell.open(&linked, 1);
    shell.open(&other, 1);
    shell.open(&real, 3);
    assert_eq!(shell.tabs(), (vec![linked, other], 0, 3));
}

#[gpui::test]
fn a_link_that_leads_elsewhere_now_does_not_hide_the_file(cx: &mut TestAppContext) {
    let mut shell = Shell::new("names-relink", cx);
    let at = shell.dir.join("link");
    link(&at, &shell.dir.join("real"));
    fs::create_dir(shell.dir.join("next")).unwrap();
    fs::write(shell.dir.join("next/note.txt"), "next").unwrap();
    let (real, linked) = (shell.path("real/note.txt"), shell.path("link/note.txt"));
    shell.open(&linked, 1);
    unlink(&at);
    link(&at, &shell.dir.join("next"));
    shell.open(&real, 2);
    assert_eq!(shell.tabs(), (vec![linked, real], 1, 2));
}

#[gpui::test]
fn restored_drafts_of_one_file_stay_apart_and_are_found_by_a_link(cx: &mut TestAppContext) {
    let mut shell = Shell::new("names-drafts", cx);
    link(&shell.dir.join("link"), &shell.dir.join("real"));
    let path = shell.path("real/note.txt");
    let other = other_case(&path);
    // The second name exists only where the disk ignores case.
    let mut second = draft(&path, "second");
    second.path = other.clone();
    shell.restore(vec![draft(&path, "first"), second]);
    let names = vec![path.clone(), other.clone()];
    shell.open(&other, 1);
    assert_eq!(shell.tabs(), (names.clone(), 1, 1));
    shell.open(&path, 1);
    assert_eq!(shell.tabs(), (names.clone(), 0, 1));
    let linked = shell.path("link/note.txt");
    shell.open(&linked, 1);
    assert_eq!(shell.tabs(), (names, 0, 1));
    shell.root.update(&mut shell.cx, |r, cx| {
        let texts = r.ed.editor_tabs.iter();
        let texts: Vec<_> = texts.map(|t| t.input.read(cx).value()).collect();
        assert_eq!(texts, ["first", "second"]);
        assert!(r.ed.editor_tabs.iter().all(|t| t.dirty));
    });
}
