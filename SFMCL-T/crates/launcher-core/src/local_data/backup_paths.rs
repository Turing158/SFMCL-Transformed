use super::conventional_path;
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Style {
    Windows,
    Unix,
}

impl Style {
    pub(super) fn absolute(path: &str) -> Option<Self> {
        let bytes = path.as_bytes();
        if matches!(bytes, [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic())
            || (path.starts_with(r"\\") || path.starts_with("//"))
                && path[2..]
                    .split(['/', '\\'])
                    .filter(|s| !s.is_empty())
                    .count()
                    >= 2
        {
            Some(Self::Windows)
        } else if path.starts_with('/') {
            Some(Self::Unix)
        } else {
            None
        }
    }
    pub(super) fn native(self) -> bool {
        (self == Self::Windows) == cfg!(windows)
    }
    fn parts(self, path: &str) -> impl Iterator<Item = &str> {
        path.split(move |c| c == '/' || (self == Self::Windows && c == '\\'))
            .filter(|s| !s.is_empty())
    }
}

pub(super) struct ProfilePath<'a> {
    style: Style,
    parts: Vec<&'a str>,
}
impl<'a> ProfilePath<'a> {
    pub(super) fn new(source: &'a Path) -> Option<Self> {
        let text = source.to_str()?;
        let style = Style::absolute(text)?;
        let parts: Vec<_> = style.parts(text).collect();
        if parts.iter().any(|p| *p == "." || *p == "..") {
            return None;
        }
        Some(Self { style, parts })
    }
    pub(super) fn foreign(&self) -> bool {
        !self.style.native()
    }
    pub(super) fn remap(&self, value: &str, destination: &Path, foreign: bool) -> Option<PathBuf> {
        if Style::absolute(value)? != self.style {
            return None;
        }
        let remap = |text: &str| {
            let mut parts = self.style.parts(text);
            for prefix in &self.parts {
                let part = parts.next()?;
                if part != *prefix
                    && !(self.style == Style::Windows
                        && part.to_lowercase() == prefix.to_lowercase())
                {
                    return None;
                }
            }
            let suffix: Vec<_> = parts.collect();
            for &part in &suffix {
                let mut components = Path::new(part).components();
                if !matches!(components.next(), Some(Component::Normal(s)) if s == part)
                    || components.next().is_some()
                {
                    return None;
                }
            }
            Some(if suffix.is_empty() {
                destination.to_owned()
            } else {
                destination.join(suffix.join("/"))
            })
        };
        if foreign {
            return remap(value);
        }
        // Resolve native aliases before deciding whether a path belongs to the profile.
        let path = Path::new(value);
        if let Some(ancestor) = path.ancestors().find(|a| a.exists()) {
            let canonical = conventional_path(&std::fs::canonicalize(ancestor).ok()?);
            let suffix = path.strip_prefix(ancestor).ok()?;
            return if suffix.as_os_str().is_empty() {
                remap(canonical.to_str()?)
            } else {
                remap(canonical.join(suffix).to_str()?)
            };
        }
        remap(value)
    }
}
