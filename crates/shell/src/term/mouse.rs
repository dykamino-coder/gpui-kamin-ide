//! Отчёты мыши для программ (vim, htop, tmux) и колесо.

use alacritty_terminal::term::TermMode;
use gpui::Modifiers;

/// Что произошло с мышью; код кнопки xterm.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MouseAction {
    Press(u8),
    Release(u8),
    /// Движение с зажатой кнопкой или без неё.
    Move(Option<u8>),
}

pub const LEFT: u8 = 0;
pub const MIDDLE: u8 = 1;
pub const RIGHT: u8 = 2;
const WHEEL_UP: u8 = 64;
const WHEEL_DOWN: u8 = 65;

/// Байты отчёта; `None` — программа такое не просила.
pub fn report(
    mode: TermMode,
    action: MouseAction,
    (col, row): (usize, usize),
    m: Modifiers,
) -> Option<Vec<u8>> {
    if !mode.intersects(TermMode::MOUSE_MODE) {
        return None;
    }
    let (button, released) = match action {
        MouseAction::Press(b) => (b, false),
        MouseAction::Release(b) => (b, true),
        MouseAction::Move(Some(b))
            if mode.intersects(TermMode::MOUSE_DRAG | TermMode::MOUSE_MOTION) =>
        {
            (b + 32, false)
        }
        MouseAction::Move(None) if mode.contains(TermMode::MOUSE_MOTION) => (3 + 32, false),
        MouseAction::Move(_) => return None,
    };
    let mods = 4 * u8::from(m.shift) + 8 * u8::from(m.alt) + 16 * u8::from(m.control);
    if mode.contains(TermMode::SGR_MOUSE) {
        let end = if released { 'm' } else { 'M' };
        let code = button + mods;
        return Some(format!("\x1b[<{code};{};{}{end}", col + 1, row + 1).into_bytes());
    }
    // Старый формат: отпускание без номера кнопки, координата — один байт
    // (или символ UTF-8), дальше 223-й ячейки он не дотягивается.
    let code = if released { 3 } else { button } + mods;
    let mut out = b"\x1b[M".to_vec();
    out.push(32 + code);
    for at in [col, row] {
        let value = 33 + at;
        if mode.contains(TermMode::UTF8_MOUSE) && value < 2048 {
            out.extend(
                char::from_u32(value as u32)?
                    .encode_utf8(&mut [0; 4])
                    .bytes(),
            );
        } else {
            out.push(u8::try_from(value).ok()?);
        }
    }
    Some(out)
}

/// Колесо внутри программы: отчёт мыши, а в полноэкранной программе без мыши
/// (less, man) — стрелки. `None` — листается история терминала.
pub fn wheel(mode: TermMode, lines: i32, cell: (usize, usize), m: Modifiers) -> Option<Vec<u8>> {
    let up = lines > 0;
    let once = if mode.intersects(TermMode::MOUSE_MODE) {
        let button = if up { WHEEL_UP } else { WHEEL_DOWN };
        report(mode, MouseAction::Press(button), cell, m)?
    } else if mode.contains(TermMode::ALT_SCREEN | TermMode::ALTERNATE_SCROLL) {
        let lead = if mode.contains(TermMode::APP_CURSOR) {
            b'O'
        } else {
            b'['
        };
        vec![0x1b, lead, if up { b'A' } else { b'B' }]
    } else {
        return None;
    };
    Some(once.repeat(lines.unsigned_abs() as usize))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAIN: Modifiers = Modifiers {
        control: false,
        alt: false,
        shift: false,
        platform: false,
        function: false,
    };

    #[test]
    fn sgr_reports_the_button_the_cell_and_the_modifiers() {
        let mode = TermMode::MOUSE_REPORT_CLICK | TermMode::SGR_MOUSE;
        let ctrl = Modifiers {
            control: true,
            ..PLAIN
        };
        assert_eq!(
            report(mode, MouseAction::Press(RIGHT), (299, 4), ctrl).unwrap(),
            b"\x1b[<18;300;5M"
        );
        assert_eq!(
            report(mode, MouseAction::Release(LEFT), (0, 0), PLAIN).unwrap(),
            b"\x1b[<0;1;1m"
        );
    }

    #[test]
    fn motion_is_sent_only_when_asked_for() {
        let click = TermMode::MOUSE_REPORT_CLICK | TermMode::SGR_MOUSE;
        let drag = TermMode::MOUSE_DRAG | TermMode::SGR_MOUSE;
        let held = MouseAction::Move(Some(LEFT));
        assert_eq!(report(click, held, (1, 1), PLAIN), None);
        assert_eq!(report(drag, held, (1, 1), PLAIN).unwrap(), b"\x1b[<32;2;2M");
        assert_eq!(report(drag, MouseAction::Move(None), (1, 1), PLAIN), None);
    }

    #[test]
    fn legacy_reports_stop_at_the_last_addressable_cell() {
        let mode = TermMode::MOUSE_REPORT_CLICK;
        let press = MouseAction::Press(LEFT);
        assert_eq!(report(mode, press, (0, 1), PLAIN).unwrap(), b"\x1b[M !\"");
        assert_eq!(report(mode, press, (223, 0), PLAIN), None);
    }

    #[test]
    fn the_wheel_scrolls_history_a_pager_or_the_program() {
        let cell = (0, 0);
        assert_eq!(wheel(TermMode::NONE, 3, cell, PLAIN), None);
        let pager = TermMode::ALT_SCREEN | TermMode::ALTERNATE_SCROLL;
        assert_eq!(wheel(pager, -2, cell, PLAIN).unwrap(), b"\x1b[B\x1b[B");
        assert_eq!(
            wheel(pager | TermMode::APP_CURSOR, 1, cell, PLAIN).unwrap(),
            b"\x1bOA"
        );
        let mouse = pager | TermMode::MOUSE_REPORT_CLICK | TermMode::SGR_MOUSE;
        assert_eq!(wheel(mouse, 1, cell, PLAIN).unwrap(), b"\x1b[<64;1;1M");
    }
}
