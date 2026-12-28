//! On real folders: what the person can do with a watched project, and what is heard.

use super::*;
use std::fs;
use std::sync::mpsc::{Receiver, channel};
use std::time::Duration;

const NAMES: [&str; 3] = [".claude\\skills", ".claude\\commands", ".claude\\agents"];
const SOON: Duration = Duration::from_secs(10);
/// Long enough for an event that must not come.
const SILENCE: Duration = Duration::from_millis(300);

struct Place(PathBuf);

impl Place {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("kamin-watch-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn put(&self, file: &str) {
        let file = self.0.join(file);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, "x").unwrap();
    }

    fn at(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Watched {
    heard: Receiver<String>,
    filter: Arc<Mutex<Filter>>,
    _thread: Thread,
}

fn watch(root: &Path) -> Watched {
    watch_for(
        root,
        &Wanted {
            names: NAMES.map(str::to_owned).into(),
            ..Wanted::default()
        },
    )
}

fn watch_for(root: &Path, wanted: &Wanted) -> Watched {
    let filter = Arc::new(Mutex::new(Filter::new(wanted)));
    let (send, heard) = channel();
    let thread = start(root.to_owned(), filter.clone(), move |event| {
        let _ = send.send(match event {
            Event::Ready => "ready".into(),
            Event::Changed => "changed".into(),
            Event::Paths(list) => list
                .iter()
                .map(|(path, moved)| format!("{}{path} ", if *moved { '+' } else { '~' }))
                .collect(),
            Event::Lost => "lost".into(),
            Event::Failed(why) => format!("failed: {why}"),
        });
    })
    .unwrap();
    let watched = Watched {
        heard,
        filter,
        _thread: thread,
    };
    assert_eq!(watched.heard.recv_timeout(SOON).unwrap(), "ready");
    watched
}

impl Watched {
    fn hears(&self) {
        let event = self.heard.recv_timeout(SOON).expect("a change is heard");
        assert!(event == "changed" || event == "lost", "{event}");
        self.settle();
    }

    fn settle(&self) {
        while self.heard.recv_timeout(SILENCE).is_ok() {}
    }

    fn hears_nothing(&self) {
        assert_eq!(self.heard.recv_timeout(SILENCE).ok(), None);
    }
}

#[test]
fn hears_the_first_skill_and_not_a_build() {
    let place = Place::new("first");
    place.put("p\\src\\a.ts");
    let watched = watch(&place.at("p"));
    for i in 0..500 {
        place.put(&format!("p\\target\\{i}.o"));
    }
    place.put("p\\.claude\\worktrees\\one\\.claude\\skills\\a\\SKILL.md");
    watched.settle();
    place.put("p\\.claude\\settings.local.json");
    watched.hears_nothing();
    place.put("p\\.claude\\skills\\tidy\\SKILL.md");
    watched.hears();
}

#[test]
fn a_watched_project_and_its_folders_can_be_renamed() {
    let place = Place::new("rename");
    place.put("p\\.claude\\skills\\tidy\\SKILL.md");
    let watched = watch(&place.at("p"));
    fs::rename(place.at("p\\.claude\\skills"), place.at("p\\.claude\\kept")).unwrap();
    watched.hears();
    fs::rename(place.at("p\\.claude"), place.at("p\\claude")).unwrap();
    watched.hears();
    fs::rename(place.at("p"), place.at("moved")).unwrap();
    watched.hears();
    // The folder that moved is no longer the project.
    place.put("moved\\.claude\\skills\\x\\SKILL.md");
    watched.hears_nothing();
    fs::rename(place.at("moved"), place.at("p")).unwrap();
    watched.hears();
    place.put("p\\.claude\\skills\\tidy\\SKILL.md");
    watched.hears();
}

#[test]
fn a_watched_project_can_be_deleted_and_made_again() {
    let place = Place::new("delete");
    place.put("p\\.claude\\skills\\tidy\\SKILL.md");
    let watched = watch(&place.at("p"));
    fs::remove_dir_all(place.at("p\\.claude")).unwrap();
    watched.hears();
    fs::remove_dir_all(place.at("p")).unwrap();
    watched.hears();
    assert!(!place.at("p").exists());
    place.put("p\\.claude\\skills\\tidy\\SKILL.md");
    watched.hears();
    place.put("p\\.claude\\agents\\a.md");
    watched.hears();
}

#[test]
fn waits_for_a_root_that_does_not_exist() {
    let place = Place::new("missing");
    let watched = watch(&place.at("p"));
    place.put("other\\.claude\\skills\\a\\SKILL.md");
    watched.hears_nothing();
    place.put("p\\.claude\\skills\\tidy\\SKILL.md");
    watched.hears();
    place.put("p\\.claude\\commands\\a.md");
    watched.hears();
}

#[test]
fn lost_events_are_told_as_lost() {
    let place = Place::new("lost");
    place.put("p\\.claude\\skills\\tidy\\SKILL.md");
    let watched = watch(&place.at("p"));
    // The watch stands still, as when the machine is too busy for it.
    let still = watched.filter.lock().unwrap();
    for i in 0..1000 {
        place.put(&format!("p\\target\\an-object-file-with-a-long-name-{i}.o"));
    }
    drop(still);
    let mut events = Vec::new();
    while let Ok(event) = watched.heard.recv_timeout(SILENCE) {
        events.push(event);
    }
    assert!(events.contains(&"lost".to_owned()), "{events:?}");
    // And it goes on.
    place.put("p\\.claude\\skills\\new\\SKILL.md");
    watched.hears();
}

#[test]
fn follows_a_root_that_is_a_junction() {
    let place = Place::new("junction");
    let link = |to: &str| {
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .args([place.at("p"), place.at(to)])
            .stdout(std::process::Stdio::null())
            .status();
        assert!(made.unwrap().success());
    };
    place.put("one\\a.txt");
    place.put("two\\a.txt");
    link("one");
    let watched = watch(&place.at("p"));
    place.put("one\\.claude\\skills\\tidy\\SKILL.md");
    watched.hears();
    fs::remove_dir(place.at("p")).unwrap();
    link("two");
    watched.hears();
    place.put("two\\.claude\\skills\\tidy\\SKILL.md");
    watched.hears();
}

#[test]
fn a_stopped_watch_holds_nothing() {
    let place = Place::new("stopped");
    place.put("p\\.claude\\skills\\tidy\\SKILL.md");
    drop(watch(&place.at("p")));
    let started = std::time::Instant::now();
    while let Err(e) = fs::rename(&place.0, place.0.with_extension("moved")) {
        assert!(started.elapsed() < SOON, "{e}");
        std::thread::sleep(Duration::from_millis(10));
    }
    fs::rename(place.0.with_extension("moved"), &place.0).unwrap();
}

#[test]
fn a_root_that_cannot_be_watched_says_so() {
    let place = Place::new("file");
    place.put("p");
    let (send, heard) = channel();
    let filter = Arc::new(Mutex::new(Filter::new(&Wanted::default())));
    let _thread = start(place.at("p"), filter, move |event| {
        let _ = send.send(matches!(event, Event::Failed(_)));
    });
    assert_eq!(heard.recv_timeout(SOON), Ok(true));
    let filter = Arc::new(Mutex::new(Filter::new(&Wanted::default())));
    assert!(start("p".into(), filter, |_| {}).is_err());
}

#[test]
fn lists_every_path_once_in_the_order_of_the_system() {
    let place = Place::new("list");
    place.put("p\\old.ts");
    let watched = watch_for(
        &place.at("p"),
        &Wanted {
            names: vec![String::new()],
            skip: vec!["target".into()],
            list: true,
            ..Wanted::default()
        },
    );
    let heard = |last: &str| {
        let mut all = String::new();
        while !all.contains(last) {
            all += &watched.heard.recv_timeout(SOON).expect(&all);
        }
        while let Ok(more) = watched.heard.recv_timeout(SILENCE) {
            all += &more;
        }
        all
    };
    let still = watched.filter.lock().unwrap();
    place.put("p\\first.txt");
    // The first event is taken alone, the rest waits for the watch.
    std::thread::sleep(Duration::from_millis(100));
    for _ in 0..5 {
        place.put("p\\src-of-it.ts");
    }
    place.put("p\\target\\a.o");
    fs::rename(place.at("p\\old.ts"), place.at("p\\new.ts")).unwrap();
    fs::remove_file(place.at("p\\new.ts")).unwrap();
    drop(still);
    let all = heard("+new.ts +new.ts");
    assert_eq!(all.matches("src-of-it.ts").count(), 1, "{all}");
    assert!(all.contains("+old.ts +new.ts +new.ts"), "{all}");
    assert!(!all.contains("target"), "{all}");
    place.put("p\\src-of-it.ts");
    let again = heard("src-of-it.ts");
    assert!(
        again
            .split_whitespace()
            .all(|event| event == "~src-of-it.ts"),
        "{again}"
    );
}
