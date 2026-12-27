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
        for entry in tar.entries().unwrap() {
            let e = entry.unwrap();
            let path = e.path().unwrap().into_owned();
            i.put(&path, e).unwrap();
        }
        i.finish(|_| Ok(())).unwrap();
    } else {
        for entry in tar.entries().unwrap() {
            assert!(entry.unwrap().unpack_in(dir).unwrap());
        }
    }
    start.elapsed()
}

#[test]
#[ignore = "manual comparison on a disposable tree"]
fn compare_unpack() {
    let bytes = archive();
    let before = measure(&bytes, false);
    let after = measure(&bytes, true);
    eprintln!("553 MiB synthetic tar.zst, 553 files. Before {before:?}, after {after:?}");
}
