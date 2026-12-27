//! Вставка в PTY.

/// Текст вставки. Программа с режимом bracketed paste (bash, zsh, vim) получает
/// его одним блоком: строки не выполняются по одной. Управляющие байты из блока
/// убираются, иначе текст мог бы сам закрыть блок и выполнить команду.
fn paste_bytes(text: &str, bracketed: bool) -> Vec<u8> {
    let text = text.replace("\r\n", "\r").replace('\n', "\r");
    if !bracketed {
        return text.into_bytes();
    }
    let body = text.replace(['\x1b', '\x03', '\u{9b}'], "");
    format!("\x1b[200~{body}\x1b[201~").into_bytes()
}

pub(crate) fn prepare(text: &str, bracketed: bool, approved: bool) -> Option<Vec<u8>> {
    if !approved && !bracketed && text.contains(['\r', '\n']) {
        return None;
    }
    Some(paste_bytes(text, bracketed))
}

#[cfg(test)]
mod tests {
    use super::{paste_bytes, prepare};

    #[test]
    fn multiline_including_trailing_enter_requires_approval() {
        for text in ["a\r", "a\n", "a\r\nb", "a\nb", "\n"] {
            assert_eq!(prepare(text, false, false), None);
            assert_eq!(prepare(text, false, true), Some(paste_bytes(text, false)));
            assert_eq!(prepare(text, true, false), Some(paste_bytes(text, true)));
        }
        assert_eq!(prepare("a", false, false), Some(vec![b'a']));
    }

    #[test]
    fn lines_end_with_a_carriage_return() {
        assert_eq!(paste_bytes("a\r\nb\nc", false), b"a\rb\rc");
    }

    #[test]
    fn a_block_cannot_be_closed_by_its_own_text() {
        assert_eq!(
            paste_bytes("ls\n\x1b[201~rm\n", true),
            b"\x1b[200~ls\r[201~rm\r\x1b[201~"
        );
    }
}
