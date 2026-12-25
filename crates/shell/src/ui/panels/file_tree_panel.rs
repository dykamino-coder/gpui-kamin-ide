//! Панель дерева файлов как ОТДЕЛЬНЫЙ компонент.
//!
//! Зачем сущность, а не функция: gpui умеет переигрывать раскладку и рисование
//! вью, который не звал `notify` — но только вью, не функции. Пока весь
//! интерфейс был одним `RootView`, дерево пересчитывалось каждый кадр окна.
//!
//! Правила компонента:
//! * состояние дерева читается из стора (`Entity<TreeState>`), копий нет;
//! * всё остальное приходит пропсами через [`FileTreePanel::set_props`], и
//!   `notify` зовётся ТОЛЬКО при реальном отличии — это и есть проверка
//!   изменений;
//! * подписка на стор ставится один раз в конструкторе.

use crate::events::{EdEvent, TreeEvent};
use crate::host_link::ShellEvent;
use crate::ui::file_list::{TreeRow, TreeState, tree_rows};
use gpui::{Context, Entity, IntoElement, Render, Window};
use kamin_theme::ThemeKind;

/// Входные данные панели. Дешёвые на сравнение: строка корня, флаги, тема.
#[derive(Clone, PartialEq)]
pub struct FileTreeProps {
    /// Корень воркспейса; `None` — «папка не открыта».
    pub workspace: Option<gpui::SharedString>,
    /// Ширина панели в логических px — бюджет усечения имён. ПРОПСОМ, а не из
    /// probe-реестра прошлого кадра: у переигранного кадра prepaint не
    /// исполняется, и панель навсегда осталась бы с прежней шириной.
    pub width: f32,
    /// Кнопка Collapse ↔ Expand: текущее состояние тумблера.
    pub all_collapsed: bool,
    /// В редакторе есть открытый файл → кнопка Locate активна.
    pub has_editor_file: bool,
    pub theme: ThemeKind,
    /// Поколение оформления (`kamin_theme::generation`): палитра расширения и
    /// иконочная тема живут в статиках, и `ThemeKind` при их смене не меняется
    /// — без этого числа панель осталась бы в старых цветах и иконках.
    pub look: u64,
}

pub struct FileTreePanel {
    tree: Entity<TreeState>,
    tx: smol::channel::Sender<ShellEvent>,
    /// Слот, в котором стоит тул: свой probe-регион на панель. Не пропс —
    /// сущность и так заведена под конкретный слот.
    probe_id: &'static str,
    props: FileTreeProps,
    /// Lines of the tree, until the store or the props change.
    lines: Option<std::rc::Rc<[TreeRow]>>,
}

impl FileTreePanel {
    pub fn new(
        tree: Entity<TreeState>,
        tx: smol::channel::Sender<ShellEvent>,
        probe_id: &'static str,
        props: FileTreeProps,
        cx: &mut Context<Self>,
    ) -> Self {
        // Изменился стор — перерисовать панель. Без подписки кэш вью держал бы
        // на экране прошлый листинг.
        cx.observe(&tree, |this, _, cx| {
            this.lines = None;
            cx.notify();
        })
        .detach();
        Self {
            tree,
            tx,
            probe_id,
            props,
            lines: None,
        }
    }

    /// Обновить пропсы. `notify` — только при отличии: иначе кэш кадра теряет
    /// смысл и панель пересчитывается каждый кадр окна, как раньше.
    pub fn set_props(&mut self, next: FileTreeProps, cx: &mut Context<Self>) {
        if self.props != next {
            self.props = next;
            self.lines = None;
            cx.notify();
        }
    }
}

impl Render for FileTreePanel {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = self.props.theme.palette();
        let (tree, root) = (&self.tree, &self.props.workspace);
        let lines = self.lines.get_or_insert_with(|| {
            let rows = root.as_ref().map(|root| tree_rows(tree.read(cx), root));
            rows.unwrap_or_default().into()
        });
        let send = |event: ShellEvent, tx: &smol::channel::Sender<ShellEvent>| {
            let _ = tx.try_send(event);
        };
        let tx = self.tx.clone();
        crate::ui::file_list::file_tree(
            self.props.workspace.as_ref().map(|w| w.as_ref()),
            tree,
            lines.clone(),
            cx,
            self.props.all_collapsed,
            self.props.has_editor_file,
            p,
            self.probe_id,
            self.props.width,
            {
                let tx = tx.clone();
                move |path| send(ShellEvent::Tree(TreeEvent::ToggleDir(path)), &tx)
            },
            {
                let tx = tx.clone();
                move |path| send(ShellEvent::Ed(EdEvent::OpenFile(path)), &tx)
            },
            {
                let tx = tx.clone();
                move |path, is_dir, x, y| {
                    send(
                        ShellEvent::Ed(EdEvent::OpenFileMenu(path, is_dir, x, y)),
                        &tx,
                    )
                }
            },
            {
                // Кнопка = ПОЛНЫЙ ремаунт (в отличие от watcher-а)
                let tx = tx.clone();
                move || send(ShellEvent::Tree(TreeEvent::RefreshTreeHard), &tx)
            },
            {
                let tx = tx.clone();
                move || send(ShellEvent::Tree(TreeEvent::CollapseTree), &tx)
            },
            {
                let tx = tx.clone();
                move || send(ShellEvent::Ed(EdEvent::LocateSelectedFile), &tx)
            },
            {
                move |path, ctrl, shift| {
                    send(
                        ShellEvent::Tree(TreeEvent::SelectTreeNode(path, ctrl, shift)),
                        &tx,
                    )
                }
            },
        )
    }
}
