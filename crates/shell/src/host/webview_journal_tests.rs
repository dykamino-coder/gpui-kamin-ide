use super::*;
use serde_json::json;
use std::fs;

const SOON: Duration = Duration::from_secs(5);

fn address(owner: &str, document: u64) -> Address {
    (owner.into(), document)
}

fn write(address: &Address, id: &str, frames: &[(u64, Value)]) {
    let frames = frames.iter().map(|(n, msg)| (*n, Arc::new(msg.clone())));
    append(address, id, frames.collect());
}

fn fresh(name: &str) -> PathBuf {
    let dir = crate::test_temp::dir(&format!("kamin-journal-{name}"));
    use_dir(&dir);
    dir
}

/// Files of the documents to come are in `dir`.
pub(crate) fn use_dir(dir: &Path) {
    forget_all();
    fs::create_dir_all(dir).unwrap();
    state().dir = Some(dir.to_path_buf());
}

/// No document of an earlier test keeps a frame or a file.
fn forget_all() {
    for document in state().documents.values_mut() {
        document.fresh.clear();
        document.held.clear();
    }
    leave(|_| true);
    settle();
}

pub(crate) fn folder() -> PathBuf {
    state().directory()
}

pub(crate) fn settle() {
    assert!(settled(SOON));
}

/// The lines on disk now.
pub(crate) fn lines(dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let text = fs::read_to_string(entry.path()).unwrap();
        out.extend(text.lines().map(String::from));
    }
    out
}

/// Pretend the files on disk were left by an earlier run.
fn age(dir: &Path) {
    settle();
    for entry in fs::read_dir(dir).unwrap().flatten() {
        let name = entry.file_name().into_string().unwrap();
        let text = fs::read(entry.path()).unwrap();
        fs::write(dir.join(name.replace(&*RUN, "earlier")), text).unwrap();
    }
    forget_all();
}

fn take(owner: &str) -> Vec<Replay> {
    let dir = state().directory();
    earlier::take(&dir, owner).0
}

/// Leave frames on disk as an earlier run that died would have.
pub(crate) fn write_earlier_run(owner: &str, id: &str, msgs: &[Value]) {
    let dir = state().directory();
    fs::create_dir_all(&dir).unwrap();
    let path = file_of(&dir, owner, 0);
    let name = path.file_name().unwrap().to_str().unwrap();
    let lines: String = msgs
        .iter()
        .enumerate()
        .map(|(n, msg)| format!("{}\n", json!({"seq":n + 1,"id":id,"owner":owner,"msg":msg})))
        .collect();
    fs::write(dir.join(name.replace(&*RUN, "earlier")), lines).unwrap();
}

#[test]
fn a_frame_is_on_disk_at_once_and_answered_frames_leave_the_file() {
    let _serial = super::super::view_resolution::serial_test();
    let dir = fresh("done");
    let doc = address("owner-d", 2);
    for n in 1..=3 {
        write(&doc, "view", &[(n, json!({ "text": n }))]);
    }
    settle();
    assert_eq!(lines(&dir).len(), 3);
    assert!(lines(&dir)[0].contains(r#""text":1"#));
    done(&doc, 1);
    done(&doc, 2);
    settle();
    let answered = |line: &&String| line.contains("\"done\"");
    assert_eq!(lines(&dir).iter().filter(answered).count(), 2);
    done(&doc, 3);
    settle();
    assert!(lines(&dir).is_empty(), "nothing is left to replay");
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1, "one open file");
    write(&doc, "view", &[(4, json!("next"))]);
    settle();
    assert_eq!(lines(&dir).len(), 1);
    close("owner-d");
    settle();
    assert_eq!(lines(&dir).len(), 1, "the page went, its frame did not");
    done(&doc, 4);
    settle();
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
    assert!(state().documents.is_empty());
}

#[test]
fn a_frame_answered_before_its_write_never_touches_the_disk() {
    let _serial = super::super::view_resolution::serial_test();
    let dir = fresh("answered-first");
    let slow = crate::disk::slow(&dir, Duration::from_millis(400));
    let (first, second) = (address("owner-1", 1), address("owner-2", 1));
    write(&first, "view", &[(1, json!("held by the disk"))]);
    // The writer is busy with the first document; the second is answered.
    std::thread::sleep(Duration::from_millis(100));
    write(&second, "view", &[(1, json!("answered"))]);
    done(&second, 1);
    settle();
    drop(slow);
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    assert_eq!(lines(&dir).len(), 1);
}

/// A flush of one document takes long; the frame of another is on disk
/// meanwhile, so the death of the program loses neither.
#[test]
fn a_flush_holds_no_other_documents_write() {
    let _serial = super::super::view_resolution::serial_test();
    let dir = fresh("flush");
    let (first, second) = (address("owner-1", 1), address("owner-2", 1));
    write(&first, "view", &[(1, json!("unanswered"))]);
    write(&second, "view", &[(1, json!("opens its file"))]);
    settle();
    done(&second, 1);
    settle();
    let _slow = crate::disk::slow(&dir, Duration::from_secs(2));
    // Past `FLUSH_AFTER`: the flush of the first document has begun.
    std::thread::sleep(Duration::from_millis(700));
    let started = Instant::now();
    write(&second, "view", &[(2, json!("during the flush"))]);
    settle();
    assert!(lines(&dir).iter().any(|l| l.contains("during the flush")));
    assert!(started.elapsed() < Duration::from_secs(1));
}

#[test]
fn the_death_of_the_program_replays_what_was_never_answered_once_and_in_order() {
    let _serial = super::super::view_resolution::serial_test();
    let dir = fresh("replay");
    for n in 1..=3 {
        write(&address("owner-r", 4), "chat", &[(n, json!({ "n": n }))]);
    }
    settle();
    done(&address("owner-r", 4), 2);
    write(&address("owner-y", 1), "tools", &[(1, json!("y"))]);
    assert!(take("owner-r").is_empty(), "this run's frames are its own");
    age(&dir);
    let frame = |n: u64| Replay {
        id: "chat".into(),
        owner: "owner-r".into(),
        msg: json!({ "n": n }),
    };
    assert_eq!(take("owner-r"), [frame(1), frame(3)]);
    assert!(take("owner-r").is_empty(), "at most once");
    assert_eq!(take("owner-y")[0].msg, json!("y"), "waits for its own page");
}

#[test]
fn a_failed_write_leaves_no_torn_line_for_the_next() {
    let _serial = super::super::view_resolution::serial_test();
    let dir = fresh("failed");
    let doc = address("owner-f", 1);
    // A file stands where the folder should be: nothing can be written.
    fs::remove_dir_all(&dir).unwrap();
    fs::write(&dir, "in the way").unwrap();
    write(&doc, "view", &[(1, json!("lost with the program"))]);
    settle();
    fs::remove_file(&dir).unwrap();
    write(&doc, "view", &[(2, json!("written"))]);
    settle();
    assert_eq!(lines(&dir).len(), 1);
    assert!(lines(&dir)[0].contains("written"));
}

#[test]
fn the_program_ends_without_empty_files_and_keeps_the_unanswered() {
    let _serial = super::super::view_resolution::serial_test();
    let dir = fresh("finish");
    let (answered, waiting) = (address("owner-a", 1), address("owner-w", 1));
    write(&answered, "view", &[(1, json!(1))]);
    write(&waiting, "view", &[(1, json!("still waits"))]);
    settle();
    done(&answered, 1);
    fs::write(dir.join("0000-earlier-1.jsonl"), "").unwrap();
    earlier::remove_empty(&dir);
    finish(SOON);
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    assert!(lines(&dir)[0].contains("still waits"));
}

#[path = "webview_journal_process_tests.rs"]
mod process_tests;
