//! Synthetic unpack timing. No GUI, registry, shortcuts or installed binaries.
use super::*;
use std::time::{Duration, Instant};

fn archive() -> Vec<u8> {
    let zip = zstd::stream::write::Encoder::new(Vec::new(), 1).unwrap();
    let mut tar = tar::Builder::new(zip);
    let bytes = vec![7u8; 1024 * 1024];
    for i in 0..553 {
        let name = match i {
            0 => APP.into(),
            1 => SETUP.into(),
            _ => format!("runtime/{i}.bin"),
        };
        let mut h = tar::Header::new_gnu();
        h.set_mode(0o644);
        h.set_size(bytes.len() as u64);
        h.set_cksum();
        tar.append_data(&mut h, name, &bytes[..]).unwrap();
    }
    tar.into_inner().unwrap().finish().unwrap()
}

fn measure(bytes: &[u8], track: bool) -> Duration {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let old = fresh(dir);
    let names = (0..553)
        .map(|i| match i {
            0 => APP.into(),
            1 => SETUP.into(),
            _ => PathBuf::from(format!("runtime/{i}.bin")),
        })
        .collect();
    let start = Instant::now();
    let mut tar = tar::Archive::new(zstd::stream::read::Decoder::new(bytes).unwrap());
    if track {
        let mut i = Install::begin(&old, names, false, |_| Ok(())).unwrap();
        for (n, entry) in tar.entries().unwrap().enumerate() {
            if n % 100 == 0 {
                eprintln!("file {n} at {:?}", start.elapsed());
            }
            let e = entry.unwrap();
            let path = e.path().unwrap().into_owned();
            i.put(&path, e).unwrap();
        }
        i.finish(|_| Ok(())).unwrap();
    } else {
        for (n, entry) in tar.entries().unwrap().enumerate() {
            if n % 100 == 0 {
                eprintln!("file {n} at {:?}", start.elapsed());
            }
            assert!(entry.unwrap().unpack_in(dir).unwrap());
        }
    }
    let duration = start.elapsed();
    eprintln!("Unpacked in {duration:?}, cleaning disposable tree");
    tmp.close().unwrap();
    duration
}

#[test]
#[ignore = "manual comparison on a disposable tree"]
fn compare_unpack() {
    const CHILD: &str = "KAMIN_SYNTHETIC_UNPACK";
    if std::env::var_os(CHILD).is_none() {
        let temp = tempfile::tempdir().unwrap();
        let status = crate::bounded::run(
            std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "retired::tests::timing_tests::compare_unpack",
                    "--ignored",
                    "--nocapture",
                ])
                .env("TMP", temp.path())
                .env("TEMP", temp.path())
                .env(CHILD, "1"),
            Duration::from_secs(180),
        )
        .expect("synthetic unpack worker");
        assert!(status.success());
        return;
    }
    eprintln!("Generating 553 MiB fixture");
    let bytes = archive();
    eprintln!("Unpacking baseline");
    let before = measure(&bytes, false);
    eprintln!("Unpacking with inventory after baseline {before:?}");
    let after = measure(&bytes, true);
    eprintln!("553 MiB synthetic tar.zst, 553 files. Before {before:?}, after {after:?}");
}
