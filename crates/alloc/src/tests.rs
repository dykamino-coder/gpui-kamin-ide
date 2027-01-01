//! Проверки политики арен: индекс опции совпадает с собранным mimalloc,
//! `configure` ставит значение, окружение остаётся сильнее.

use super::{
    ARENA_RESERVE, ARENA_RESERVE_KIB, PAGE_COMMIT_ON_DEMAND, arena_reserve_kib, configure,
};
use std::ffi::{CStr, c_char, c_void};

unsafe extern "C" {
    fn mi_options_print_out(
        out: unsafe extern "C" fn(msg: *const c_char, arg: *mut c_void),
        arg: *mut c_void,
    );
}

unsafe extern "C" fn collect(msg: *const c_char, arg: *mut c_void) {
    // SAFETY: `arg` — `&mut String` из `printed_options`, `msg` — C-строка mimalloc.
    let out = unsafe { &mut *arg.cast::<String>() };
    out.push_str(&unsafe { CStr::from_ptr(msg) }.to_string_lossy());
}

fn printed_options() -> Vec<String> {
    let mut text = String::new();
    // SAFETY: обратный вызов пишет только в `text`, живущий дольше вызова.
    unsafe { mi_options_print_out(collect, (&raw mut text).cast()) };
    text.lines()
        .filter_map(|line| line.strip_prefix("option '"))
        .filter_map(|rest| rest.split('\'').next())
        .map(str::to_owned)
        .collect()
}

#[test]
fn option_indices_match_linked_mimalloc() {
    let names = printed_options();
    for (index, name) in [
        (ARENA_RESERVE, "arena_reserve"),
        (PAGE_COMMIT_ON_DEMAND, "page_commit_on_demand"),
    ] {
        assert_eq!(
            names.get(index as usize).map(String::as_str),
            Some(name),
            "{names:?}"
        );
    }
}

#[test]
#[allow(
    clippy::disallowed_methods,
    reason = "the test checks that the allocator's own environment override still wins"
)]
fn configure_sets_arena_reserve_unless_environment_overrides() {
    configure();
    if std::env::var_os("MIMALLOC_ARENA_RESERVE").is_none() {
        assert_eq!(arena_reserve_kib(), i64::from(ARENA_RESERVE_KIB));
    }
}
