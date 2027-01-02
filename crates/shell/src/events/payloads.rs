//! Значения событий: история файловых операций, страницы Customize и hover-зоны.

/// Запись undo-стека файл-операций (Ctrl+Z; инверсия — в root::undo_fs).
#[derive(Clone)]
pub enum FsUndo {
    /// Создан файл/папка → undo = в корзину.
    Create(String),
    /// Переименован from→to → undo = обратно.
    Rename { from: String, to: String },
    /// Удалён (в корзину) → undo = restore из корзины.
    Delete(String, crate::file_undo::Receipt),
    /// Успешная операция без безопасной инверсии останавливает историю проекта.
    Blocked(&'static str),
    /// Вставка: dst создан; cut_src=Some(исходник) для cut → undo = вернуть.
    Paste {
        dst: String,
        cut_src: Option<String>,
    },
}

/// Contributed-контейнер `location = "customize"` и его страницы —
/// то, что CustomizeMode рисует как раскрываемый узел с детьми.
#[derive(Clone)]
pub struct CzContainer {
    pub id: String,
    pub title: String,
    pub icon: String,
    pub views: Vec<CzPage>,
}

/// Одна contributed-страница Customize (`contributes.views[<container>]`).
#[derive(Clone)]
pub struct CzPage {
    pub id: String,
    pub name: String,
    pub icon: String,
}

/// Часть составной hover-зоны панели действий сессии/проекта.
/// Строка и вынесенная панель учитываются независимо, чтобы их одновременные
/// leave/enter не зависели от порядка mouse-listener'ов GPUI.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HoverPillSource {
    Anchor,
    Panel,
}

/// The Zen mode: every open chat on screen at once.
#[derive(Clone, Debug)]
pub enum ZenEvent {
    Toggle,
    Console(bool),
    /// The person works in this chat now.
    Pick(String),
    /// Points down for the canvas, from a chat with nothing to scroll.
    Wheel(f32),
    /// Text came and no page has the keyboard. It waits under this number.
    Writes(u64),
    /// Text without a key went into this page, which may be past the edge.
    WritesIn(String),
    /// The chat of this page is there: nothing on it is loading.
    /// Its page, and the document that says so.
    Stands(String, u64),
    /// This page has drawn what it missed while nobody saw it.
    Current(String),
    /// Only this chat, in the usual layout.
    Alone(String),
}
