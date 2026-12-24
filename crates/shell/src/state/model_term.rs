//! Поля `RootView`, вынесенные группой `term`

#[derive(Default)]
pub struct TerminalState {
    /// Локальные терминалы (portable-pty + alacritty grid), мульти-шелл;
    /// Focus для ввода; term_menu_open — «+» дропдаун профилей.
    pub terminals: Vec<crate::term::TermSession>,
    pub term_active: usize,
    pub term_menu_open: bool,
    /// Persist-дефолтный шелл («звёздочка» в пикере, им открываются новые).
    pub term_default_shell: Option<String>,
    /// Open-in-terminal requested before the first profile snapshot arrived.
    pub pending_cwd: Option<String>,
    /// Coalesce shell requests until the event pump handles them.
    pub spawn_pending: bool,
    /// Клавиатура сейчас у терминала, и окно активно.
    pub focused: bool,
    /// Набираемый в IME текст, ещё не принятый.
    pub marked: String,
    /// Кнопка мыши, нажатие которой ушло программе.
    pub held: Option<u8>,
    /// Последняя ячейка, о которой программе сообщила мышь.
    pub reported: Option<(usize, usize)>,
    /// Последнее нажатие клавиши: сразу после него курсор не мигает.
    pub typed_at: Option<std::time::Instant>,
    /// Доля строки (или щелчка), не докрученная тачпадом.
    pub wheel_rest: f32,
    /// Идёт mouse-выделение в терминале (drag от mouse-down).
    pub term_selecting: bool,
    /// Открытая полоса поиска.
    pub find: Option<crate::state::term_find::TermFind>,
    /// Окно видимых табов терминала: индекс первого (overflow-шевроны).
    /// Горизонтальный скролл полосы табов терминала (`overflow-x: auto`).
    pub term_tab_scroll: gpui::ScrollHandle,
}
