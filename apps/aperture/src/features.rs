use rune::prefs::{Prefs, PrefsError};

use crate::annotate::Tool;
use crate::picker::Mode;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Feature {
    Gif,
    Video,
    Text,
    Pen,
    Line,
    Arrow,
    Box,
    Redact,
}

impl Feature {
    const ALL: [Self; 8] = [
        Self::Gif,
        Self::Video,
        Self::Text,
        Self::Pen,
        Self::Line,
        Self::Arrow,
        Self::Box,
        Self::Redact,
    ];
    const ANNOTATIONS: [Self; 5] = [Self::Pen, Self::Line, Self::Arrow, Self::Box, Self::Redact];

    pub const fn for_mode(mode: Mode) -> Option<Self> {
        match mode {
            Mode::Screenshot => None,
            Mode::Gif => Some(Self::Gif),
            Mode::Video => Some(Self::Video),
            Mode::Text => Some(Self::Text),
        }
    }

    pub const fn for_tool(tool: Tool) -> Self {
        match tool {
            Tool::Pen => Self::Pen,
            Tool::Line => Self::Line,
            Tool::Arrow => Self::Arrow,
            Tool::Box => Self::Box,
            Tool::Redact => Self::Redact,
        }
    }

    fn key(self) -> &'static str {
        match self {
            Self::Gif => "feature_gif",
            Self::Video => "feature_video",
            Self::Text => "feature_text",
            Self::Pen => "feature_pen",
            Self::Line => "feature_line",
            Self::Arrow => "feature_arrow",
            Self::Box => "feature_box",
            Self::Redact => "feature_redact",
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Features([bool; Feature::ALL.len()]);

impl Default for Features {
    fn default() -> Self {
        Self([true; Feature::ALL.len()])
    }
}

impl Features {
    pub fn load(prefs: &Prefs) -> Self {
        Self(Feature::ALL.map(|feature| prefs.get(feature.key()).unwrap_or(true)))
    }

    pub fn set(
        self,
        prefs: &mut Prefs,
        feature: Feature,
        enabled: bool,
    ) -> Result<Self, PrefsError> {
        prefs.set(feature.key(), &enabled)?;
        let mut next = self;
        next.0[feature as usize] = enabled;
        Ok(next)
    }

    pub fn enabled(self, feature: Feature) -> bool {
        self.0[feature as usize]
    }

    pub fn allows(self, feature: Option<Feature>) -> bool {
        feature.is_none_or(|feature| self.enabled(feature))
    }

    pub fn has_annotations(self) -> bool {
        Feature::ANNOTATIONS
            .into_iter()
            .any(|feature| self.enabled(feature))
    }
}
