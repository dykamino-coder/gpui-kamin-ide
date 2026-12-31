use super::*;
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Priorities belong to the whole process: these tests go one by one.
fn turn() -> MutexGuard<'static, ()> {
    static TURN: Mutex<()> = Mutex::new(());
    TURN.lock().unwrap_or_else(PoisonError::into_inner)
}

fn base(thread: u32) -> i32 {
    let mut found = None;
    threads::each(std::process::id(), |id, base| {
        if id == thread {
            found = Some(base);
        }
    });
    found.expect("own thread")
}

#[test]
fn a_background_thread_ends_as_an_ordinary_one() {
    let _turn = turn();
    let (tell, told) = mpsc::channel();
    let (end, ends) = mpsc::channel::<()>();
    let worker = std::thread::spawn(move || {
        // SAFETY: the pseudo handle of this thread.
        unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) }.unwrap();
        tell.send(unsafe { GetCurrentThreadId() }).unwrap();
        let _ = ends.recv();
    });
    let thread = told.recv().unwrap();
    let ours = || base(unsafe { GetCurrentThreadId() });
    assert!(base(thread) < ours());
    // The runner may have started the tests in another class: `now` ends that too.
    now();
    assert_eq!(base(thread), ours());
    drop(end);
    worker.join().unwrap();
}

#[test]
fn an_exit_that_gave_way_ends_as_an_ordinary_program() {
    let _turn = turn();
    // SAFETY: the pseudo handle of this process.
    let class = || unsafe { GetPriorityClass(GetCurrentProcess()) };
    give_way();
    let waits = class();
    now();
    assert_eq!(waits, BELOW_NORMAL_PRIORITY_CLASS.0);
    assert_eq!(class(), NORMAL_PRIORITY_CLASS.0);
}

#[test]
fn an_exit_that_hangs_is_hurried_for_a_bounded_time() {
    let passes = std::cell::Cell::new(0);
    let pass = || passes.set(passes.get() + 1);
    let (exit, over) = mpsc::channel();
    assert!(hurry(&over, AGAIN * 3, pass));
    assert!((1..=3).contains(&passes.get()), "{}", passes.get());
    drop(exit);
    assert!(!hurry(&over, AGAIN * 3, pass), "the exit is over");
}

#[test]
fn an_idle_child_of_the_same_program_becomes_ordinary() {
    let _turn = turn();
    use std::os::windows::{io::AsRawHandle as _, process::CommandExt as _};
    let mut child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "web::process::exit::hurry::tests::waits_as_a_child",
        ])
        .args(["--ignored", "--nocapture"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .creation_flags(IDLE_PRIORITY_CLASS.0)
        .spawn()
        .unwrap();
    // SAFETY: the handle lives as long as `child`.
    let class = || unsafe { GetPriorityClass(HANDLE(child.as_raw_handle())) };
    let before = class();
    now();
    let after = class();
    let mut saw_child_thread = false;
    threads::each(child.id(), |_, _| saw_child_thread = true);
    drop(child.stdin.take());
    child.wait().unwrap();
    assert!(saw_child_thread);
    assert_eq!(before, IDLE_PRIORITY_CLASS.0);
    assert_eq!(after, NORMAL_PRIORITY_CLASS.0);
}

#[test]
#[ignore = "the child of the test above"]
fn waits_as_a_child() {
    let _ = std::io::stdin().read_line(&mut String::new());
}
