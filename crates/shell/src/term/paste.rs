//! Вставка в PTY.

/// Текст вставки. Программа с режимом bracketed paste (bash, zsh, vim) получает
/// его одним блоком: строки не выполняются по одной. Управляющие байты из блока
/// убираются, иначе текст мог бы сам закрыть блок и выполнить команду.
pub fn paste_bytes(text: &str, bracketed: bool) -> Vec<u8> {
    let text = text.replace("\r\n", "\r").replace('\n', "\r");
    if !bracketed {
        return text.into_bytes();
    }
    let body = text.replace(['\x1b', '\x03', '\u{9b}'], "");
    format!("\x1b[200~{body}\x1b[201~").into_bytes()
}

#[cfg(test)]
mod tests {
    use super::paste_bytes;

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
