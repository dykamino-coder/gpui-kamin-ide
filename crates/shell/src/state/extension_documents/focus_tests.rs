//! Places are counted in UTF-16 units, as VS Code does.
use super::*;

#[test]
fn places_count_utf16_units_and_survive_the_way_back() {
    let text = Rope::from("one\r\na\u{1F600}б\n");
    let line = "one\r\n".len();
    assert_eq!(place(&text, 2), json!({ "line": 0, "character": 2 }));
    let after_emoji = line + "a\u{1F600}".len();
    assert_eq!(
        place(&text, after_emoji),
        json!({ "line": 1, "character": 3 })
    );
    assert_eq!(offset(&text, 1, 3), after_emoji);
    // Past the end of a line is its end, past the last line is the end of the text.
    assert_eq!(offset(&text, 1, usize::MAX), text.len() - 1);
    assert_eq!(offset(&text, 9, 0), text.len());
}
