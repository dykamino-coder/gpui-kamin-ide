//! Headless session lifecycle, including input before the native process starts.

use super::*;

#[test]
fn wait_error_is_not_exit_one() {
    let (tx, rx) = smol::channel::unbounded();
    let events = Events { id: 9, tx };
    let (status, completion) = mpsc::channel();
    let elapsed = std::time::Duration::ZERO;
    report_wait(
        &events,
        &status,
        Err(std::io::Error::other("wait refused")),
        elapsed,
    );
    assert!(matches!(
        rx.try_recv(),
        Ok(ShellEvent::Term(TermEvent::TermError {
            id: 9,
            op: "wait",
            ..
        }))
    ));
    assert!(completion.try_recv().is_err());
    report_wait(&events, &status, Ok(1), elapsed);
    assert!(matches!(completion.try_recv(), Ok(Control::Exited(1, _))));
}

#[test]
fn pending_tab_keeps_input_and_a_busy_grid_reuses_the_last_frame() {
    use super::super::{colors::Ink, io};
    let (tx, rx) = smol::channel::unbounded();
    let profile = ShellProfile {
        id: "test".into(),
        label: "test".into(),
        program: String::new(),
        args: vec![],
        icon: "test",
    };
    let (mut session, job) = TermSession::reserve(&profile, None, tx);
    let ink = Ink {
        fg: 0xffffffff,
        bg: 0xff,
        cursor: 0xffffffff,
    };
    session.show(true);
    let first = session.screen(&ink, None);
    assert!(std::rc::Rc::ptr_eq(&first, &session.screen(&ink, None)));
    let held = job.term.lock().unwrap();
    session.input(b"early");
    assert!(std::rc::Rc::ptr_eq(&first, &session.screen(&ink, None)));
    assert!(
        matches!(rx.try_recv(),Ok(ShellEvent::Term(TermEvent::TermWakeup{id,..})) if id==session.id)
    );
    drop(held);
    let next = session.screen(&ink, None);
    assert!(!std::rc::Rc::ptr_eq(&first, &next));
    let light = Ink {
        bg: 0xffffffff,
        ..ink
    };
    assert!(!std::rc::Rc::ptr_eq(&next, &session.screen(&light, None)));
    drop(session);
    assert!(matches!(job.commands.recv(), Ok(Control::Stop)));
    drop(job.term);
    drop(job.writer);
    let mut bytes = Vec::new();
    io::pump(&mut bytes, job.input, job.events, &job.shared);
    assert_eq!(bytes, b"early");
}

#[cfg(windows)]
#[test]
fn review_termination_of_a_live_conpty_child_is_successful() {
    use std::io;
    let pty = native_pty_system().openpty(PtySize::default()).unwrap();
    let mut cmd = CommandBuilder::new("cmd.exe");
    cmd.arg("/d");
    cmd.arg("/q");
    cmd.arg("/k");
    let mut child = pty.slave.spawn_command(cmd).unwrap();
    drop(pty.slave);
    // ClosePseudoConsole may wait for the last output to be consumed.
    let writer = pty.master.take_writer().unwrap();
    let mut reader = pty.master.try_clone_reader().unwrap();
    let drain = std::thread::spawn(move || io::copy(&mut reader, &mut io::sink()));
    let mut stop = super::super::process::killer(child.as_ref()).unwrap();
    assert!(child.try_wait().unwrap().is_none());
    let result = stop.kill();
    if result.is_err() {
        let _ = child.kill();
    }
    child.wait().unwrap();
    result.unwrap();
    stop.kill().unwrap();
    drop(writer);
    drop(pty.master);
    if let Err(error) = drain.join().unwrap() {
        assert!(matches!(error.raw_os_error(), Some(109 | 232)), "{error}");
    }
}

pub(crate) fn fixture() -> (TermSession, Job) {
    let (tx, _) = smol::channel::unbounded();
    let profile = ShellProfile {
        id: "test".into(),
        label: "test".into(),
        program: String::new(),
        args: vec![],
        icon: "test",
    };
    TermSession::reserve(&profile, None, tx)
}

/// How often the terminal of this job was written to since the last look.
pub(crate) fn writes(job: &Job) -> usize {
    job.input.try_iter().count()
}

#[test]
fn review_resize_collapses_before_stop_and_exit() {
    let (mut session, job) = fixture();
    for cols in 101..=1000 {
        session.resize(cols, 30);
    }
    session.control.send(Control::Stop).unwrap();
    job.status
        .send(Control::Exited(1, std::time::Duration::ZERO))
        .unwrap();
    assert!(matches!(job.commands.recv(), Ok(Control::Resize)));
    assert_eq!(job.shared.take_resize(), (1000, 30));
    assert!(matches!(job.commands.recv(), Ok(Control::Stop)));
    assert!(matches!(job.commands.recv(), Ok(Control::Exited(1, _))));
}

#[test]
fn review_busy_grid_preserves_search_matches() {
    use crate::term::{colors::Ink, search::Find};
    let (session, job) = fixture();
    let mut parser: alacritty_terminal::vte::ansi::Processor = Default::default();
    parser.advance(&mut *job.term.lock().unwrap(), b"needle");
    let ink = Ink {
        fg: 0xffffffff,
        bg: 0xff,
        cursor: 0xffffffff,
    };
    let mut find = Find::default();
    find.set("needle", true);
    let visible = |find: &mut Find| session.screen(&ink, Some(find));
    let first = visible(&mut find);
    assert_eq!(first.rows[0].found, [(0, 6)]);
    let _busy = job.term.lock().unwrap();
    session.invalidate();
    assert_eq!(first.rows[0].found, visible(&mut find).rows[0].found);
}

#[test]
fn review_closed_pipe_after_exit_is_not_a_writer_error() {
    use std::io::{self, Write};
    struct Closed;
    impl Write for Closed {
        fn write(&mut self, _: &[u8]) -> io::Result<usize> {
            Err(io::ErrorKind::BrokenPipe.into())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let (mut session, job) = fixture();
    let (tx, rx) = smol::channel::unbounded();
    let events = Events { id: session.id, tx };
    session.write(b"queued");
    session.shared.exited.store(true, Ordering::Release);
    session.write(b"late");
    drop(session);
    drop(job.term);
    drop(job.writer);
    super::super::io::pump(Closed, job.input, events, &job.shared);
    assert!(rx.is_empty());
}

#[test]
fn confirmed_exit_wakes_an_idle_writer_even_if_the_tab_is_retained() {
    let (session, job) = fixture();
    job.shared.exited.store(true, Ordering::Release);
    job.writer.finish();
    assert!(job.input.try_recv().is_ok());
    drop(job.input);
    let (tx, rx) = smol::channel::unbounded();
    let mut writer = session.writer.clone();
    writer.events.tx = tx;
    writer.send(b"raced", &session.shared);
    assert!(rx.is_empty());
}
