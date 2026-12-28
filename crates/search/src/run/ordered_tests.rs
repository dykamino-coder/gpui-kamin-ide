use super::*;
use crate::args::parse;

#[test]
fn every_window_is_the_same_sorted_prefix_with_parallel_readers() {
    let root = std::env::temp_dir().join(format!("kamin-ordered-{}", std::process::id()));
    for dir in ["z", "a", "a/deep", "b"] {
        let dir = root.join(dir);
        std::fs::create_dir_all(&dir).unwrap();
        for n in (0..12).rev() {
            std::fs::write(dir.join(format!("row{n}")), b"before\nhit\nafter\n").unwrap();
        }
    }
    std::fs::write(root.join("a.txt"), b"hit\n").unwrap();
    let flag = AtomicBool::new(false);
    let mut control = Control {
        cancelled: &flag,
        progress: None,
        deadline: None,
        max_bytes: usize::MAX,
        max_records: 0,
    };
    for flags in ["-n", "--count", "-C 1"] {
        let mut args: Vec<_> = flags.split_whitespace().map(String::from).collect();
        args.extend(["--sort", "path", "-e", "hit", "--"].map(String::from));
        args.push(root.to_string_lossy().into_owned());
        let mut query = parse(&args).unwrap();
        query.threads = Some(1);
        control.max_records = 0;
        control.max_bytes = usize::MAX;
        let full = run(&query, &root, &control).unwrap();
        assert_eq!(full.code, 0, "{}", full.stderr);
        let lines: Vec<_> = full.stdout.split_inclusive(|&c| c == b'\n').collect();
        assert!(lines.len() >= 49);
        assert!(String::from_utf8_lossy(lines[0]).contains("deep"));
        query.threads = Some(4);
        for n in [1, 2, 3, 7, 20, 21, 40, 41, lines.len()] {
            control.max_records = n;
            let page = run(&query, &root, &control).unwrap();
            assert_eq!(page.stdout, lines[..n].concat(), "{flags} window {n}");
            assert_eq!(page.truncated, n < lines.len(), "{flags} window {n}");
        }
        control.max_records = 0;
        control.max_bytes = 109;
        let page = run(&query, &root, &control).unwrap();
        assert_eq!(page.stdout, full.stdout[..109]);
        assert!(page.truncated);
    }
    std::fs::remove_dir_all(root).unwrap();
}

/// Enough files for the list of the tree to take over from the walk in order.
#[test]
fn a_large_tree_is_searched_once_and_in_order() {
    let root = std::env::temp_dir().join(format!("kamin-ordered-large-{}", std::process::id()));
    let mut names = Vec::new();
    for dir in 0..15 {
        let dir = format!("d{dir}");
        std::fs::create_dir_all(root.join(&dir)).unwrap();
        for n in 0..50 {
            let name = PathBuf::from(&dir).join(format!("f{n}"));
            std::fs::write(root.join(&name), b"hit\n").unwrap();
            names.push(name);
        }
        let beside = PathBuf::from(format!("{dir}.txt"));
        std::fs::write(root.join(&beside), b"hit\n").unwrap();
        names.push(beside);
    }
    std::fs::write(root.join(".ignore"), b"d7/\n").unwrap();
    names.retain(|name| !name.starts_with("d7"));
    names.sort_unstable();
    let expected: String = names
        .iter()
        .map(|name| format!("{}:1\n", root.join(name).display()))
        .collect();
    let mut args: Vec<_> = ["--count", "--sort", "path", "-e", "hit", "--"]
        .map(String::from)
        .into();
    args.push(root.to_string_lossy().into_owned());
    let query = parse(&args).unwrap();
    let flag = AtomicBool::new(false);
    let control = Control {
        cancelled: &flag,
        progress: None,
        deadline: None,
        max_bytes: usize::MAX,
        max_records: 0,
    };
    for _ in 0..5 {
        let all = run(&query, &root, &control).unwrap();
        assert_eq!(String::from_utf8_lossy(&all.stdout), expected);
    }
    std::fs::remove_dir_all(root).unwrap();
}
