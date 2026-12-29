//! Route each shell event to a single domain handler.
use crate::events::{CzEvent, EdEvent, ShellEvent, TermEvent, TreeEvent};

impl crate::root::RootView {
    pub fn apply(&mut self, event: ShellEvent, cx: &mut gpui::Context<Self>) -> bool {
        let needs_frame = self.needs_event_frame(&event);
        match &event {
            #[cfg(debug_assertions)]
            ShellEvent::NativeAcceptance { .. } => self.apply_native_acceptance(event, cx),
            ShellEvent::HostReady { .. }
            | ShellEvent::HostRpc { .. }
            | ShellEvent::WsConnected
            | ShellEvent::WsDisconnected
            | ShellEvent::HostEvent { .. } => self.apply_connection(event, cx),
            ShellEvent::SessionListFailed(..)
            | ShellEvent::SessionListRetry(..)
            | ShellEvent::InitialSessionList(..)
            | ShellEvent::SessionRefresh
            | ShellEvent::SessionMutationFailed(..)
            | ShellEvent::LocalSessionPinned { .. }
            | ShellEvent::LocalSessionClosed { .. }
            | ShellEvent::Sessions { .. }
            | ShellEvent::ToggleProjectCollapse { .. }
            | ShellEvent::ActivateSession { .. }
            | ShellEvent::OpenSessionMenu { .. }
            | ShellEvent::CloseSessionMenu
            | ShellEvent::OpenRenamePresetPrompt { .. }
            | ShellEvent::ToggleNewSessionMenu { .. }
            | ShellEvent::NewEmptySession
            | ShellEvent::NewSessionInFolderPrompt
            | ShellEvent::BeginRename { .. }
            | ShellEvent::CommitRename
            | ShellEvent::CancelRename
            | ShellEvent::ChipPress { .. }
            | ShellEvent::ChipDragOver { .. }
            | ShellEvent::PressReleased
            | ShellEvent::ChatBound(_)
            | ShellEvent::SessionSelectSettled(..)
            | ShellEvent::RetryChatSwitch => self.apply_sessions(event, cx),
            ShellEvent::Ed(EdEvent::LocateSelectedFile)
            | ShellEvent::Ed(EdEvent::FileMenuOpenIn { .. })
            | ShellEvent::Tree(TreeEvent::RefreshTreeHard)
            | ShellEvent::Tree(TreeEvent::RefreshTree)
            | ShellEvent::Tree(TreeEvent::DiskChanged(_))
            | ShellEvent::Tree(TreeEvent::CollapseTree)
            | ShellEvent::Tree(TreeEvent::DirListing { .. })
            | ShellEvent::Tree(TreeEvent::ToggleDir { .. })
            | ShellEvent::Ed(EdEvent::OpenFileMenu { .. })
            | ShellEvent::Ed(EdEvent::CloseFileMenu)
            | ShellEvent::Ed(EdEvent::FileOpenFailed { .. }) => self.apply_tree_listing(event, cx),
            ShellEvent::Tree(TreeEvent::DecoSet { .. })
            | ShellEvent::Tree(TreeEvent::DecoInvalidate { .. })
            | ShellEvent::Tree(TreeEvent::SelectTreeNode { .. })
            | ShellEvent::Ed(EdEvent::FsCut { .. })
            | ShellEvent::Ed(EdEvent::FsCopy { .. })
            | ShellEvent::Ed(EdEvent::FsPaste { .. })
            | ShellEvent::Ed(EdEvent::FsDropMove { .. })
            | ShellEvent::Cz(CzEvent::ToggleProblemsFile { .. })
            | ShellEvent::Cz(CzEvent::ProblemsShowMore)
            | ShellEvent::Tree(TreeEvent::TreeChildren { .. })
            | ShellEvent::Tree(TreeEvent::TreeMetaSet { .. })
            | ShellEvent::Tree(TreeEvent::TreeChanged { .. }) => {
                self.apply_tree_decorations(event, cx)
            }
            ShellEvent::Tree(TreeEvent::TreeClick { .. })
            | ShellEvent::Tree(TreeEvent::TreeReveal { .. })
            | ShellEvent::Tree(TreeEvent::TreeDnd { .. })
            | ShellEvent::Tree(TreeEvent::TreeDragStart { .. })
            | ShellEvent::Tree(TreeEvent::TreeDrop { .. })
            | ShellEvent::Tree(TreeEvent::TreeCheckbox { .. })
            | ShellEvent::Ed(EdEvent::SetFileMode { .. })
            | ShellEvent::Ed(EdEvent::PageAddress { .. })
            | ShellEvent::Ed(EdEvent::OpenFile { .. })
            | ShellEvent::Ed(EdEvent::OpenFileAt { .. })
            | ShellEvent::Ed(EdEvent::OpenTextLocation { .. })
            | ShellEvent::Ed(EdEvent::FileOpened { .. })
            | ShellEvent::Ed(EdEvent::ToggleFileTabsOverflow)
            | ShellEvent::Ed(EdEvent::PushFsUndo { .. })
            | ShellEvent::Ed(EdEvent::UndoFsOp)
            | ShellEvent::Ed(EdEvent::FsDeletePermanent { .. }) => {
                self.apply_tree_interaction(event)
            }
            ShellEvent::Ed(EdEvent::Document { .. })
            | ShellEvent::Ed(EdEvent::FsDelete { .. })
            | ShellEvent::Ed(EdEvent::PathMoved { .. })
            | ShellEvent::Ed(EdEvent::FilesChanged { .. }) => self.apply_editor(event, cx),
            ShellEvent::ToggleFindInFiles
            | ShellEvent::CloseFindInFiles
            | ShellEvent::ActivateFindHit { .. }
            | ShellEvent::FindInFilesResults { .. } => self.apply_find_in_files(event),
            ShellEvent::OpenDevtools { .. }
            | ShellEvent::Cz(CzEvent::DiagSnapshot { .. })
            | ShellEvent::Cz(CzEvent::DiagSet { .. })
            | ShellEvent::OpenToolTabMenu { .. }
            | ShellEvent::Ed(EdEvent::OpenInTerminal { .. })
            | ShellEvent::OpenModal { .. }
            | ShellEvent::OpenToolPicker { .. }
            | ShellEvent::OpenFilePanelMenu { .. }
            | ShellEvent::Cz(CzEvent::OpenCustomizePanel { .. })
            | ShellEvent::Ed(EdEvent::CloseEditorTab { .. })
            | ShellEvent::Ed(EdEvent::SelectEditorTab { .. })
            | ShellEvent::Ed(EdEvent::CloseOtherEditorTabs { .. })
            | ShellEvent::Ed(EdEvent::CloseEditorTabsRight { .. })
            | ShellEvent::Ed(EdEvent::CloseAllEditorTabs)
            | ShellEvent::Ed(EdEvent::OpenEditorTabMenu { .. })
            | ShellEvent::Ed(EdEvent::TogglePinEditorTab { .. })
            | ShellEvent::Ed(EdEvent::CloseEditorTabMenu)
            | ShellEvent::OpenSaveLayoutPrompt
            | ShellEvent::ToggleQuickOpen
            | ShellEvent::CloseQuickOpen
            | ShellEvent::ActivateQuickHit { .. }
            | ShellEvent::QuickOpenResults { .. }
            | ShellEvent::Ed(EdEvent::EditorFind) => self.apply_editor(event, cx),
            ShellEvent::TooltipShow { .. }
            | ShellEvent::TooltipHide
            | ShellEvent::CloseInputOverlays
            | ShellEvent::Cz(CzEvent::ExplorerMenuItems { .. })
            | ShellEvent::QuickPickShow { .. }
            | ShellEvent::CloseToolTabMenu
            | ShellEvent::ToolMenuSub { .. }
            | ShellEvent::Cz(CzEvent::InstallVsixPrompt)
            | ShellEvent::QuickPickToggle { .. }
            | ShellEvent::QuickPickResolve { .. }
            | ShellEvent::ConfirmModal
            | ShellEvent::ConfirmModalInput { .. }
            | ShellEvent::CloseModal
            | ShellEvent::CloseToolPicker
            | ShellEvent::TogglePalette
            | ShellEvent::ClosePalette
            | ShellEvent::PaletteGate { .. }
            | ShellEvent::Toast { .. }
            | ShellEvent::OwnedToast { .. }
            | ShellEvent::CloseOwnedToasts { .. }
            | ShellEvent::ToastAction { .. }
            | ShellEvent::DismissToast { .. }
            | ShellEvent::ToastGone { .. }
            | ShellEvent::ExpireToast { .. }
            | ShellEvent::ShowToastDetails { .. }
            | ShellEvent::WebMenu { .. }
            | ShellEvent::WebMenuCmd { .. }
            | ShellEvent::FocusStep { .. }
            | ShellEvent::OverlayMove { .. }
            | ShellEvent::ToggleLayoutPopover
            | ShellEvent::ToggleAppearancePopover
            | ShellEvent::OverlayRowHover { .. }
            | ShellEvent::SetOverlayQuery { .. }
            | ShellEvent::ExternalToast { .. }
            | ShellEvent::ToggleWorkspaceSymbols
            | ShellEvent::CloseWorkspaceSymbols
            | ShellEvent::WorkspaceSymbolsResults { .. } => self.apply_overlays(event, cx),
            ShellEvent::HoverPill { .. } | ShellEvent::DismissHoverPill => {
                self.apply_sessions(event, cx)
            }
            ShellEvent::Term(TermEvent::TermClose { .. })
            | ShellEvent::Term(TermEvent::ToggleTermMenu) => self.apply_terminal(event, cx),
            ShellEvent::Cz(CzEvent::ToggleCustomizeContribGroup { .. })
            | ShellEvent::ToggleTabsOverflow { .. }
            | ShellEvent::ActivityClicked { .. }
            | ShellEvent::ToggleSidebar
            | ShellEvent::OverwriteLayoutPreset { .. }
            | ShellEvent::ExportPreset { .. }
            | ShellEvent::ExportPresets
            | ShellEvent::ImportPresets
            | ShellEvent::PinTool { .. } => self.apply_layout_panels(event, cx),
            ShellEvent::Cz(CzEvent::ToggleCustomize)
            | ShellEvent::Cz(CzEvent::LegacyBridge { .. })
            | ShellEvent::Cz(CzEvent::SetCustomizePanel { .. })
            | ShellEvent::Cz(CzEvent::ToggleExtension { .. })
            | ShellEvent::Cz(CzEvent::ToggleProblemsFilter { .. })
            | ShellEvent::Cz(CzEvent::PrefsLoaded { .. })
            | ShellEvent::Cz(CzEvent::SetPref { .. })
            | ShellEvent::Ed(EdEvent::TabDragOver { .. })
            | ShellEvent::ToggleLayoutFlag { .. }
            | ShellEvent::ToggleSlotPanel { .. }
            | ShellEvent::ToggleFileCard
            | ShellEvent::ApplyLayoutPreset { .. }
            | ShellEvent::DeleteLayoutPreset { .. }
            | ShellEvent::SetDefaultLayoutPreset { .. }
            | ShellEvent::ToolDragOverTab { .. } => self.apply_layout_presets(event),
            ShellEvent::Cz(CzEvent::ExtensionIcon { .. })
            | ShellEvent::Cz(CzEvent::StatusBarSnapshot { .. })
            | ShellEvent::Cz(CzEvent::StatusBarUpsert { .. })
            | ShellEvent::Cz(CzEvent::StatusBarRemove { .. })
            | ShellEvent::Cz(CzEvent::ThemesList { .. })
            | ShellEvent::Cz(CzEvent::IconThemesList { .. })
            | ShellEvent::Cz(CzEvent::SetIconTheme { .. })
            | ShellEvent::Cz(CzEvent::IconThemeLoaded { .. })
            | ShellEvent::Cz(CzEvent::UpdateAvailable { .. })
            | ShellEvent::Cz(CzEvent::KeybindingsList { .. })
            | ShellEvent::Cz(CzEvent::CustomizePages { .. })
            | ShellEvent::Cz(CzEvent::SetCustomizeContribPage { .. })
            | ShellEvent::Tree(TreeEvent::RevealView { .. }) => self.apply_customize_pages(event),
            ShellEvent::Cz(CzEvent::ExtensionsLoaded { .. })
            | ShellEvent::Cz(CzEvent::ExtensionsStatus { .. })
            | ShellEvent::Cz(CzEvent::UninstallExtension { .. })
            | ShellEvent::Commands { .. }
            | ShellEvent::Cz(CzEvent::StatusCounts { .. })
            | ShellEvent::Cz(CzEvent::StartUpdateInstall)
            | ShellEvent::Cz(CzEvent::UpdateReady { .. })
            | ShellEvent::Cz(CzEvent::UpdateProgress { .. })
            | ShellEvent::Cz(CzEvent::UpdateInstallFailed { .. })
            | ShellEvent::Cz(CzEvent::GracefulQuit { .. })
            | ShellEvent::SetThemeChoice { .. }
            | ShellEvent::Cz(CzEvent::SetContributedTheme { .. })
            | ShellEvent::Cz(CzEvent::ThemeRead { .. })
            | ShellEvent::RunCommand { .. }
            | ShellEvent::Cz(CzEvent::CheckForUpdates) => self.apply_extensions_updates(event, cx),
            ShellEvent::Term(TermEvent::TermWakeup { .. })
            | ShellEvent::Term(TermEvent::TermError { .. })
            | ShellEvent::Term(TermEvent::TermInput { .. })
            | ShellEvent::Term(TermEvent::TermProfilesChanged)
            | ShellEvent::Term(TermEvent::TermEnsureShell)
            | ShellEvent::Term(TermEvent::TermExited { .. })
            | ShellEvent::Term(TermEvent::TermRestart { .. })
            | ShellEvent::Term(TermEvent::TermClipboard { .. })
            | ShellEvent::Term(TermEvent::TermTabScroll { .. })
            | ShellEvent::Term(TermEvent::TermSetDefaultShell { .. })
            | ShellEvent::Term(TermEvent::TermNew { .. })
            | ShellEvent::Term(TermEvent::TermScroll { .. })
            | ShellEvent::Term(TermEvent::TermSelect { .. }) => self.apply_terminal(event, cx),
            ShellEvent::Term(TermEvent::WebviewHtml { .. })
            | ShellEvent::Term(TermEvent::WebviewForgotten { .. })
            | ShellEvent::Term(TermEvent::WvJs { .. })
            | ShellEvent::Term(TermEvent::WebviewAlive { .. })
            | ShellEvent::Term(TermEvent::ForceViewLoadError { .. })
            | ShellEvent::Term(TermEvent::RetryView { .. })
            | ShellEvent::Term(TermEvent::RestartForWeb { .. }) => self.apply_webview(event, cx),
            ShellEvent::Ed(EdEvent::CopyToClipboard { .. })
            | ShellEvent::Ed(EdEvent::CopyRelativePath { .. })
            | ShellEvent::Cz(CzEvent::DesignSample { .. })
            | ShellEvent::Cz(CzEvent::PushSysLog { .. })
            | ShellEvent::Cz(CzEvent::OutputEvent { .. })
            | ShellEvent::Cz(CzEvent::ClearOutputChannel { .. })
            | ShellEvent::Cz(CzEvent::SelectOutputChannel { .. })
            | ShellEvent::Cz(CzEvent::SystemLog { .. })
            | ShellEvent::Cz(CzEvent::SetSysLogLevel { .. })
            | ShellEvent::Cz(CzEvent::ClearSystemLog) => self.apply_output(event, cx),
            ShellEvent::Workspace { .. }
            | ShellEvent::TitlebarDevtools
            | ShellEvent::Ed(EdEvent::GotoLine { .. })
            | ShellEvent::MoveToolTo { .. }
            | ShellEvent::UnpinTool { .. }
            | ShellEvent::Ed(EdEvent::TabPress { .. })
            | ShellEvent::ToolPress { .. }
            | ShellEvent::ShowTool { .. } => self.apply_misc(event, cx),
        }
        self.checkpoint_if_changed(cx);
        needs_frame
    }
}
