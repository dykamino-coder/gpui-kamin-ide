//! Every session keeps its own file and selection, whichever of them is in front.
use super::*;
use crate::state::editor_journal::{Entry, Sheet};
use crate::{events::EdEvent, host_link::ShellEvent};
use gpui::{AppContext as _, Entity, TestAppContext, VisualTestContext, div};
use kamin_ws::{HostReply, RpcFrame};
use std::{net::TcpListener, time::Duration};
use tungstenite::Message;

#[test]
fn columns_keep_empty_rows_and_short_ends_in_file_order() {
    let text = Rope::from("abc\n\nx\n😀yz");
    let value = multiple("a".into(), &text, &[(12, 7), (1, 3), (4, 4), (5, 6)]);
    assert_eq!(value["text"], "bc\n\nx\n😀y");
    assert_eq!(value["startLine"], 1);
    assert_eq!(value["endLine"], 4);
    assert_eq!(
        value["ranges"],
        json!([
            [1, 2, 1, 4, 2],
            [2, 1, 2, 1, 0],
            [3, 1, 3, 2, 1],
            [4, 1, 4, 4, 3]
        ])
    );
}

#[test]
fn overlapping_text_counts_once_and_separate_carets_stay_separate() {
    let text = Rope::from("abc def ghi\r\nxyz");
    let value = multiple("a".into(), &text, &[(8, 11), (0, 2), (1, 3), (14, 14)]);
    assert_eq!(value["text"], "abc\nghi\n");
    assert_eq!(
        value["ranges"],
        json!([[1, 1, 1, 4, 3], [1, 9, 1, 12, 3], [2, 2, 2, 2, 0]])
    );
    let moved = multiple("a".into(), &text, &[(14, 14), (4, 4)]);
    assert_eq!(moved["ranges"], json!([[1, 5, 1, 5, 0], [2, 2, 2, 2, 0]]));
}

#[test]
fn long_columns_have_one_text_budget_and_keep_their_full_dimensions() {
    let text = Rope::from("abcdefghij\n".repeat(5000));
    let marks: Vec<_> = (0..5000).map(|i| (11 * i, 11 * i + 10)).collect();
    let value = multiple("a".into(), &text, &marks);
    assert_eq!(value["text"].as_str().unwrap().len(), LONGEST);
    assert_eq!(value["ranges"][4999], json!([5000, 1, 5000, 11, 10]));
}

#[test]
fn a_selection_names_the_lines_it_covers() {
    let text = Rope::from("one\r\ntwo\nthree\n");
    let whole = |from, to| lines(&text, &(from..to));
    assert_eq!(whole(1, 1), (1, 1));
    assert_eq!(
        whole(5, 5),
        (2, 2),
        "a caret at the start of a line is on it"
    );
    assert_eq!(whole(0, 5), (1, 1), "the break at its end adds no line");
    assert_eq!(whole(0, 6), (1, 2));
    assert_eq!(whole(5, text.len()), (2, 3));
}

#[test]
fn a_long_selection_reaches_past_what_the_host_keeps() {
    for before in ["", "a"] {
        let text = Rope::from(format!("{before}{}", "\u{1F600}".repeat(LONGEST)));
        let sent = cut(&text, 0..text.len()).encode_utf16().count();
        // Never half a pair, and always more than is kept: the host marks the cut by that.
        assert_eq!(sent, LONGEST - before.len());
        assert!(sent > 40_000);
    }
    assert_eq!(cut(&Rope::from("abc"), 1..3), "bc");
}

/// A host that says what it hears of one method: its first two arguments.
fn host(told: &'static str) -> (Arc<WsClient>, impl Fn() -> (String, Value)) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (heard, news) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut ws = tungstenite::accept(listener.accept().unwrap().0).unwrap();
        while let Ok(Message::Text(data)) = ws.read() {
            let Ok(RpcFrame::Req { id, method, params }) = serde_json::from_str(&data) else {
                continue;
            };
            if method == told {
                let name = params[0].as_str().unwrap_or_default();
                let said = (name.to_owned(), params.get(1).cloned().unwrap_or_default());
                let _ = heard.send(said);
            }
            let reply = RpcFrame::Res {
                id,
                ok: true,
                value: Some(json!(true)),
                error: None,
            };
            let reply = serde_json::to_string(&reply).unwrap();
            if ws.send(Message::text(reply)).is_err() {
                break;
            }
        }
    });
    let client = WsClient::connect(
        port,
        "fixture",
        Arc::new(|_, _| {}),
        Arc::new(|_, _, _| HostReply::Later),
        Arc::new(|| {}),
    )
    .unwrap();
    let next = move || news.recv_timeout(Duration::from_secs(10)).expect("news");
    (Arc::new(client), next)
}

struct Blank;
impl gpui::Render for Blank {
    fn render(
        &mut self,
        _: &mut gpui::Window,
        _: &mut gpui::Context<Self>,
    ) -> impl gpui::IntoElement {
        div()
    }
}

fn show(root: &Entity<RootView>, active: &str, open: &[&str], cx: &mut VisualTestContext) {
    let sessions: Vec<_> = ["a", "b", "c"]
        .iter()
        .map(|id| {
            json!({"id": id, "name": id, "projectId": "p", "lastOpened": 1, "createdAt": 1,
                   "pinned": false, "color": "#89b4fa", "open": open.contains(id)})
        })
        .collect();
    let all = json!({
        "projects": [{"id": "p", "folderPath": null, "createdAt": 1}],
        "sessions": sessions,
        "activeSessionId": active
    });
    root.update(cx, |root, cx| {
        root.sessions = Some(serde_json::from_value(all).unwrap());
        root.sync_editor_owner(cx);
        root.sync_focus(cx);
    });
}

/// Opens a file in the session in front, as a click in the tree does.
fn open(root: &Entity<RootView>, name: &str, cx: &mut VisualTestContext) -> String {
    let dir = crate::test_temp::dir("shown-files");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(name);
    std::fs::write(&path, "first\nsecond\nthird\n").unwrap();
    let path = path.display().to_string();
    cx.update(|window, cx| {
        root.update(cx, |root, cx| {
            root.open_owned(path.clone(), None);
            let ticket = root.ed.owners.pending.last().unwrap().ticket;
            let file = crate::editor_file::read(&path).unwrap();
            root.apply(ShellEvent::Ed(EdEvent::FileOpened(ticket, file)), cx);
            root.frame_editor_open(window, cx);
        })
    });
    path
}

fn select(root: &Entity<RootView>, range: Range<usize>, cx: &mut VisualTestContext) {
    root.update(cx, |root, cx| {
        let input = root.ed.editor_tabs[root.ed.editor_active].input.clone();
        input.update(cx, |input, cx| input.set_selected_range(range, cx));
        root.sync_focus(cx);
    });
}

fn file(path: &str, start: usize, end: usize, text: &str) -> Value {
    json!({ "path": path, "startLine": start, "endLine": end, "text": text })
}

fn program(
    client: Arc<WsClient>,
    cx: &mut TestAppContext,
) -> (Entity<RootView>, VisualTestContext) {
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    root.update(cx, |root, _| root.ed.owners.test_client = Some(client));
    let window = cx.add_window(|window, cx| {
        let blank = cx.new(|_| Blank);
        gpui_component::Root::new(blank, window, cx)
    });
    (root, VisualTestContext::from_window(*window, cx))
}

/// The extension host starts anew behind the connection that stays.
fn respawn(root: &Entity<RootView>, cx: &mut VisualTestContext) {
    let event = ShellEvent::HostEvent("kamin:exthost:respawned".into(), Value::Null);
    root.update(cx, |root, cx| root.apply(event, cx));
}

#[gpui::test]
fn a_new_extension_host_hears_which_editor_is_in_front(cx: &mut TestAppContext) {
    let (client, news) = host("kamin:editor:active");
    let (root, mut visual) = program(client, cx);
    let cx = &mut visual;
    show(&root, "a", &["a"], cx);
    assert_eq!(news().0, "", "no file yet");
    let one = open(&root, "one.rs", cx);
    assert_eq!(news().0, one);
    respawn(&root, cx);
    assert_eq!(news().0, one);
}

#[gpui::test]
fn every_open_session_tells_its_own_file_and_only_what_changed(cx: &mut TestAppContext) {
    let (client, news) = host("kamin:editor:session");
    let (root, mut visual) = program(client, cx);
    let cx = &mut visual;
    // The files of "c" were not read since the program started.
    let asleep = crate::test_temp::dir("shown-files").join("asleep.rs");
    let asleep = asleep.display().to_string();
    root.update(cx, |root, _| {
        let entry = Entry {
            path: asleep.clone(),
            ..Default::default()
        };
        let sheet = Sheet {
            active: Some(asleep.clone()),
            tabs: vec![entry],
        };
        let books = &mut root.ed.owners.journal.books;
        books.insert("c".into(), Arc::new(sheet));
    });

    show(&root, "a", &["a", "b", "c"], cx);
    assert_eq!(news(), ("c".into(), file(&asleep, 1, 1, "")));
    let one = open(&root, "one.rs", cx);
    assert_eq!(news(), ("a".into(), file(&one, 1, 1, "")));
    select(&root, 6..13, cx);
    assert_eq!(news(), ("a".into(), file(&one, 2, 2, "second\n")));

    // Another session comes in front: nothing is news but its own file.
    show(&root, "b", &["a", "b", "c"], cx);
    let two = open(&root, "two.rs", cx);
    assert_eq!(news(), ("b".into(), file(&two, 1, 1, "")));
    show(&root, "a", &["a", "b", "c"], cx);
    show(&root, "b", &["a", "b", "c"], cx);
    select(&root, 3..3, cx);
    select(&root, 7..7, cx);
    assert_eq!(news(), ("b".into(), file(&two, 2, 2, "")));

    // A session that is closed has no file. A new extension host hears of all.
    show(&root, "b", &["a", "b"], cx);
    assert_eq!(news(), ("c".into(), Value::Null));
    respawn(&root, cx);

    assert_eq!(news(), ("a".into(), file(&one, 2, 2, "second\n")));
    assert_eq!(news(), ("b".into(), file(&two, 2, 2, "")));
}

#[gpui::test]
fn a_closed_session_tells_its_file_as_soon_as_it_is_chosen(cx: &mut TestAppContext) {
    let (client, news) = host("kamin:editor:session");
    let (root, mut visual) = program(client, cx);
    let cx = &mut visual;
    show(&root, "b", &["a", "b"], cx);
    let two = open(&root, "two.rs", cx);
    assert_eq!(news(), ("b".into(), file(&two, 1, 1, "")));
    show(&root, "a", &["a"], cx);
    assert_eq!(news(), ("b".into(), Value::Null));

    root.update(cx, |root, cx| {
        // The list of the host is here: a closed session can be chosen.
        root.session_select.store.ready();
        root.apply(ShellEvent::ActivateSession("b".into()), cx);
        root.sync_focus(cx);
    });
    assert_eq!(news(), ("b".into(), file(&two, 1, 1, "")));
}
