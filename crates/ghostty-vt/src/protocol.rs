use super::sys;

/// OSC 9;4 progress state. Reports are snapshots: the latest one wins.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProgressState {
    Remove,
    Set,
    Error,
    Indeterminate,
    Pause,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgressReport {
    pub state: ProgressState,
    /// 0 through 100, or `None` when the program omitted the percentage.
    pub percent: Option<u8>,
}

/// OSC 7501 program status state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProgramStatusState {
    Idle,
    Working,
    Done,
    Blocked,
    Error,
    Clear,
}

/// What a blocked program needs from the user (OSC 7501).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProgramStatusKind {
    None,
    Permission,
    Question,
    Auth,
}

/// One OSC 7501 report. The application keeps records keyed by `id`; the
/// terminal itself does not store them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramStatusReport {
    pub state: ProgramStatusState,
    pub kind: ProgramStatusKind,
    /// 0 through 100, or `None` when omitted.
    pub percent: Option<u8>,
    pub id: String,
    pub app: String,
    pub title: String,
    pub message: String,
}

/// The OSC 22 pointer shape requested by the running program.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MouseShape {
    Default,
    ContextMenu,
    Help,
    Pointer,
    Progress,
    Wait,
    Cell,
    Crosshair,
    Text,
    VerticalText,
    Alias,
    Copy,
    Move,
    NoDrop,
    NotAllowed,
    Grab,
    Grabbing,
    AllScroll,
    ColResize,
    RowResize,
    NResize,
    EResize,
    SResize,
    WResize,
    NEResize,
    NWResize,
    SEResize,
    SWResize,
    EWResize,
    NSResize,
    NESWResize,
    NWSEResize,
    ZoomIn,
    ZoomOut,
}

impl MouseShape {
    pub(crate) fn from_raw(raw: sys::GhosttyMouseShape) -> Self {
        match raw {
            sys::GHOSTTY_MOUSE_SHAPE_DEFAULT => Self::Default,
            sys::GHOSTTY_MOUSE_SHAPE_CONTEXT_MENU => Self::ContextMenu,
            sys::GHOSTTY_MOUSE_SHAPE_HELP => Self::Help,
            sys::GHOSTTY_MOUSE_SHAPE_POINTER => Self::Pointer,
            sys::GHOSTTY_MOUSE_SHAPE_PROGRESS => Self::Progress,
            sys::GHOSTTY_MOUSE_SHAPE_WAIT => Self::Wait,
            sys::GHOSTTY_MOUSE_SHAPE_CELL => Self::Cell,
            sys::GHOSTTY_MOUSE_SHAPE_CROSSHAIR => Self::Crosshair,
            sys::GHOSTTY_MOUSE_SHAPE_TEXT => Self::Text,
            sys::GHOSTTY_MOUSE_SHAPE_VERTICAL_TEXT => Self::VerticalText,
            sys::GHOSTTY_MOUSE_SHAPE_ALIAS => Self::Alias,
            sys::GHOSTTY_MOUSE_SHAPE_COPY => Self::Copy,
            sys::GHOSTTY_MOUSE_SHAPE_MOVE => Self::Move,
            sys::GHOSTTY_MOUSE_SHAPE_NO_DROP => Self::NoDrop,
            sys::GHOSTTY_MOUSE_SHAPE_NOT_ALLOWED => Self::NotAllowed,
            sys::GHOSTTY_MOUSE_SHAPE_GRAB => Self::Grab,
            sys::GHOSTTY_MOUSE_SHAPE_GRABBING => Self::Grabbing,
            sys::GHOSTTY_MOUSE_SHAPE_ALL_SCROLL => Self::AllScroll,
            sys::GHOSTTY_MOUSE_SHAPE_COL_RESIZE => Self::ColResize,
            sys::GHOSTTY_MOUSE_SHAPE_ROW_RESIZE => Self::RowResize,
            sys::GHOSTTY_MOUSE_SHAPE_N_RESIZE => Self::NResize,
            sys::GHOSTTY_MOUSE_SHAPE_E_RESIZE => Self::EResize,
            sys::GHOSTTY_MOUSE_SHAPE_S_RESIZE => Self::SResize,
            sys::GHOSTTY_MOUSE_SHAPE_W_RESIZE => Self::WResize,
            sys::GHOSTTY_MOUSE_SHAPE_NE_RESIZE => Self::NEResize,
            sys::GHOSTTY_MOUSE_SHAPE_NW_RESIZE => Self::NWResize,
            sys::GHOSTTY_MOUSE_SHAPE_SE_RESIZE => Self::SEResize,
            sys::GHOSTTY_MOUSE_SHAPE_SW_RESIZE => Self::SWResize,
            sys::GHOSTTY_MOUSE_SHAPE_EW_RESIZE => Self::EWResize,
            sys::GHOSTTY_MOUSE_SHAPE_NS_RESIZE => Self::NSResize,
            sys::GHOSTTY_MOUSE_SHAPE_NESW_RESIZE => Self::NESWResize,
            sys::GHOSTTY_MOUSE_SHAPE_NWSE_RESIZE => Self::NWSEResize,
            sys::GHOSTTY_MOUSE_SHAPE_ZOOM_IN => Self::ZoomIn,
            sys::GHOSTTY_MOUSE_SHAPE_ZOOM_OUT => Self::ZoomOut,
            _ => Self::Text,
        }
    }

    /// CSS-compatible name; the platform maps unsupported names to its default.
    pub fn name(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::ContextMenu => "context-menu",
            Self::Help => "help",
            Self::Pointer => "pointer",
            Self::Progress => "progress",
            Self::Wait => "wait",
            Self::Cell => "cell",
            Self::Crosshair => "crosshair",
            Self::Text => "text",
            Self::VerticalText => "vertical-text",
            Self::Alias => "alias",
            Self::Copy => "copy",
            Self::Move => "move",
            Self::NoDrop => "no-drop",
            Self::NotAllowed => "not-allowed",
            Self::Grab => "grab",
            Self::Grabbing => "grabbing",
            Self::AllScroll => "all-scroll",
            Self::ColResize => "col-resize",
            Self::RowResize => "row-resize",
            Self::NResize => "n-resize",
            Self::EResize => "e-resize",
            Self::SResize => "s-resize",
            Self::WResize => "w-resize",
            Self::NEResize => "ne-resize",
            Self::NWResize => "nw-resize",
            Self::SEResize => "se-resize",
            Self::SWResize => "sw-resize",
            Self::EWResize => "ew-resize",
            Self::NSResize => "ns-resize",
            Self::NESWResize => "nesw-resize",
            Self::NWSEResize => "nwse-resize",
            Self::ZoomIn => "zoom-in",
            Self::ZoomOut => "zoom-out",
        }
    }
}

/// OSC 133 semantic prompt step.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SemanticPromptKind {
    PromptStart,
    InputStart,
    OutputStart,
    CommandEnd,
}

/// Which prompt a `PromptStart` event starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SemanticPromptPromptKind {
    Primary,
    Right,
    Continuation,
    Secondary,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SemanticPromptReport {
    pub kind: SemanticPromptKind,
    pub prompt_kind: SemanticPromptPromptKind,
    pub has_exit_code: bool,
    pub exit_code: i32,
    pub command: String,
    pub error: String,
    pub cursor_at_prompt: bool,
}

/// Why text is being inserted. A clipboard paste may become a Kitty paste
/// event when the program enabled mode 5522; dropped paths and scripted text
/// are always written as text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasteSource {
    Clipboard,
    Text,
}

/// Result of [`crate::Terminal::paste`]. Bytes are ready for the PTY, never borrowed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PasteOutcome {
    /// False when there was no non-empty text representation.
    pub pasted: bool,
    pub bytes: Vec<u8>,
}

/// Owned effects. The caller decides how to deliver replies to its PTY.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    WritePty(Vec<u8>),
    Bell,
    Notification { title: String, body: String },
    Progress(ProgressReport),
    ProgramStatus(ProgramStatusReport),
    SemanticPrompt(SemanticPromptReport),
    TitleChanged(String),
    WorkingDirectoryChanged(String),
    Reset,
}

pub(crate) fn percent(value: i8) -> Option<u8> {
    u8::try_from(value).ok().filter(|value| *value <= 100)
}

pub(crate) fn progress_state(raw: sys::GhosttyTerminalProgressState) -> Option<ProgressState> {
    Some(match raw {
        sys::GHOSTTY_TERMINAL_PROGRESS_STATE_REMOVE => ProgressState::Remove,
        sys::GHOSTTY_TERMINAL_PROGRESS_STATE_SET => ProgressState::Set,
        sys::GHOSTTY_TERMINAL_PROGRESS_STATE_ERROR => ProgressState::Error,
        sys::GHOSTTY_TERMINAL_PROGRESS_STATE_INDETERMINATE => ProgressState::Indeterminate,
        sys::GHOSTTY_TERMINAL_PROGRESS_STATE_PAUSE => ProgressState::Pause,
        _ => return None,
    })
}

pub(crate) fn program_status_state(
    raw: sys::GhosttyProgramStatusState,
) -> Option<ProgramStatusState> {
    Some(match raw {
        sys::GHOSTTY_PROGRAM_STATUS_STATE_IDLE => ProgramStatusState::Idle,
        sys::GHOSTTY_PROGRAM_STATUS_STATE_WORKING => ProgramStatusState::Working,
        sys::GHOSTTY_PROGRAM_STATUS_STATE_DONE => ProgramStatusState::Done,
        sys::GHOSTTY_PROGRAM_STATUS_STATE_BLOCKED => ProgramStatusState::Blocked,
        sys::GHOSTTY_PROGRAM_STATUS_STATE_ERROR => ProgramStatusState::Error,
        sys::GHOSTTY_PROGRAM_STATUS_STATE_CLEAR => ProgramStatusState::Clear,
        _ => return None,
    })
}

pub(crate) fn program_status_kind(raw: sys::GhosttyProgramStatusKind) -> ProgramStatusKind {
    match raw {
        sys::GHOSTTY_PROGRAM_STATUS_KIND_PERMISSION => ProgramStatusKind::Permission,
        sys::GHOSTTY_PROGRAM_STATUS_KIND_QUESTION => ProgramStatusKind::Question,
        sys::GHOSTTY_PROGRAM_STATUS_KIND_AUTH => ProgramStatusKind::Auth,
        _ => ProgramStatusKind::None,
    }
}

pub(crate) fn semantic_prompt_kind(
    raw: sys::GhosttySemanticPromptKind,
) -> Option<SemanticPromptKind> {
    Some(match raw {
        sys::GHOSTTY_SEMANTIC_PROMPT_PROMPT_START => SemanticPromptKind::PromptStart,
        sys::GHOSTTY_SEMANTIC_PROMPT_INPUT_START => SemanticPromptKind::InputStart,
        sys::GHOSTTY_SEMANTIC_PROMPT_OUTPUT_START => SemanticPromptKind::OutputStart,
        sys::GHOSTTY_SEMANTIC_PROMPT_COMMAND_END => SemanticPromptKind::CommandEnd,
        _ => return None,
    })
}

pub(crate) fn semantic_prompt_prompt_kind(
    raw: sys::GhosttySemanticPromptPromptKind,
) -> SemanticPromptPromptKind {
    match raw {
        sys::GHOSTTY_SEMANTIC_PROMPT_PROMPT_RIGHT => SemanticPromptPromptKind::Right,
        sys::GHOSTTY_SEMANTIC_PROMPT_PROMPT_CONTINUATION => SemanticPromptPromptKind::Continuation,
        sys::GHOSTTY_SEMANTIC_PROMPT_PROMPT_SECONDARY => SemanticPromptPromptKind::Secondary,
        _ => SemanticPromptPromptKind::Primary,
    }
}
