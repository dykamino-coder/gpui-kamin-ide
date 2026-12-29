//! Two copies of the program over one folder of data.
use super::*;
use std::sync::mpsc;

const OTHER_PROCESS: &str = "KAMIN_JOURNAL_TEST_DIR";

/// The second program of the next test; without its variable it does nothing.
#[test]
fn the_other_process() {
    let Ok(dir) = crate::environment::var(OTHER_PROCESS) else {
        return;
    };
    use_dir(Path::new(&dir));
    write(
        &address("owner-p", 1),
        "chat",
        &[(1, json!("not answered"))],
    );
    settle();
    println!("\nwritten");
    std::thread::sleep(Duration::from_secs(60));
}

/// Another copy of the program is alive and its frame is unanswered: it is
/// not given twice. When that copy dies, the frame is given here once.
#[test]
fn a_living_copy_keeps_its_frames_and_a_dead_one_leaves_them() {
    use std::io::{BufRead as _, BufReader};
    static GIVEN: Mutex<Option<mpsc::Sender<Vec<Replay>>>> = Mutex::new(None);
    let _serial = super::super::view_resolution::serial_test();
    let dir = fresh("two-copies");
    let name = "host::webview_journal::tests::process_tests::the_other_process";
    let mut other = std::process::Command::new(std::env::current_exe().unwrap())
        .args([name, "--exact", "--nocapture"])
        .env(OTHER_PROCESS, &dir)
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let output = BufReader::new(other.stdout.take().unwrap());
    assert!(output.lines().any(|line| line.unwrap() == "written"));
    let (tx, given) = mpsc::channel();
    *GIVEN.lock().unwrap() = Some(tx);
    replay("owner-p", |_, frames| {
        let _ = GIVEN.lock().unwrap().as_ref().unwrap().send(frames);
    });
    settle();
    earlier::remove_empty(&dir);
    assert!(given.try_recv().is_err(), "the living copy still has it");
    assert_eq!(lines(&dir).len(), 1);
    other.kill().unwrap();
    // The page that asked is given it without asking again.
    let frames = given.recv_timeout(SOON).unwrap();
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0].msg, json!("not answered"));
    other.wait().unwrap();
    assert!(take("owner-p").is_empty());
    assert!(lines(&dir).is_empty());
}
