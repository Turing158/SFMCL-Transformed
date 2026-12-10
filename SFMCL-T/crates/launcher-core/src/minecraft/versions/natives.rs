use super::{extract_for, os_name, Library};
use crate::{
    config::Settings,
    minecraft::java,
    paths::{safe_join, valid_name},
};
use anyhow::{anyhow, Result};
use serde_json::Value;
use std::{
    collections::{BTreeSet, HashSet},
    path::{Path, PathBuf},
};

mod linux_arm64;
#[cfg(test)]
mod tests;
pub(super) use linux_arm64::library as linux_arm64_library;

#[derive(Clone, Debug)]
pub struct GamePlatform {
    pub(super) os: &'static str,
    pub(super) arch: String,
}

pub struct GameLibraries {
    pub target: GamePlatform,
    pub files: Vec<Library>,
    pub(crate) first_thread: bool,
    pub(super) missing: BTreeSet<String>,
    pub(super) lwjgl_archives: HashSet<String>,
}

impl GameLibraries {
    pub fn check_compatible(&self) -> Result<()> {
        if let Some(module) = self.missing.first() {
            return Err(self.target.incompatible(module));
        }
        Ok(())
    }
    pub fn extract(&self, root: &Path, id: &str) -> Result<PathBuf> {
        extract_for(root, id, &self.files, &self.target, None)
    }
    pub fn extract_for_launch(&self, root: &Path, id: &str) -> Result<PathBuf> {
        self.check_compatible()?;
        extract_for(
            root,
            id,
            &self.files,
            &self.target,
            Some(&self.lwjgl_archives),
        )
    }
}

impl GamePlatform {
    pub fn host() -> Self {
        Self::for_jvm(std::env::consts::ARCH)
    }
    pub fn for_jvm(arch: &str) -> Self {
        Self {
            os: os_name(),
            arch: java::architecture(arch).into(),
        }
    }
    pub(super) fn with_arch(&self, arch: &str) -> Self {
        Self {
            os: self.os,
            arch: arch.to_owned(),
        }
    }
    // Vanilla can be installed before Java. Launch resolves again with the selected JVM.
    pub(crate) async fn for_install(settings: &Settings) -> Self {
        if !settings.java_path.is_empty() {
            if let Ok(runtime) = java::probe(&settings.java_path).await {
                return Self::for_jvm(&runtime.architecture);
            }
        }
        Self::host()
    }
    pub(crate) fn separator(&self) -> &'static str {
        if self.os == "windows" {
            ";"
        } else {
            ":"
        }
    }
    pub(crate) fn native_directory(&self, root: &Path, id: &str) -> Result<PathBuf> {
        valid_name(id)?;
        valid_name(&self.arch)?;
        safe_join(
            root,
            format!("versions/{id}/natives/{}-{}", self.os, self.arch),
        )
    }
    pub(super) fn incompatible(&self, library: &str) -> anyhow::Error {
        anyhow!("{library} 没有适用于 {} / {} JVM 的 LWJGL 原生库。请选择提供对应原生库的游戏版本，或在系统支持时改用与库架构匹配的 Java（例如 x64）。", self.os, self.arch)
    }
    pub(super) fn accepts_classifier(
        &self,
        coordinate: &str,
        arch: Option<&str>,
        rule_arch: bool,
    ) -> bool {
        match arch {
            Some(arch) => java::architecture(arch) == self.arch,
            // Upstream LWJGL 3's unsuffixed native is x64. A repack may declare another arch.
            None => !coordinate.starts_with("org.lwjgl:") || rule_arch || self.arch == "x64",
        }
    }
    pub(super) fn legacy_classifier(&self, native: &str, classifiers: &Value) -> Result<String> {
        if let Some(choices) = classifiers.as_object() {
            if native.starts_with("natives-") {
                if let Some(key) = choices.keys().find(|key| {
                    split_classifier(key).is_some_and(|(os, arch)| {
                        os == self.os && arch.is_some_and(|a| java::architecture(a) == self.arch)
                    })
                }) {
                    return Ok(key.clone());
                }
            }
        }
        if native.contains("${arch}") {
            let bits = match self.arch.as_str() {
                "x86" | "arm" | "arm32" => "32",
                arch if arch.contains("64") || arch == "s390x" => "64",
                _ => anyhow::bail!("无法为 {} JVM 解析 native 分类 {}", self.arch, native),
            };
            return Ok(native.replace("${arch}", bits));
        }
        Ok(native.into())
    }
    pub(super) fn binary_matches(&self, name: &str, bytes: &[u8]) -> Option<bool> {
        if self.os == "linux"
            && (name.ends_with(".so") || name.contains(".so."))
            && bytes.starts_with(b"\x7fELF")
        {
            let machine: [u8; 2] = bytes.get(18..20)?.try_into().ok()?;
            let machine = match bytes.get(5)? {
                1 => u16::from_le_bytes(machine),
                2 => u16::from_be_bytes(machine),
                _ => return None,
            };
            let expected = match self.arch.as_str() {
                "x86" => (3, 1, 1),
                "x64" => (62, 2, 1),
                "arm64" => (183, 2, 1),
                "arm" | "arm32" => (40, 1, 1),
                "riscv64" => (243, 2, 1),
                "ppc64le" => (21, 2, 1),
                "s390x" => (22, 2, 2),
                _ => return None,
            };
            return Some((machine, bytes[4], bytes[5]) == expected);
        }
        if self.os != "osx" || !(name.ends_with(".dylib") || name.ends_with(".jnilib")) {
            return None;
        }
        let expected = match self.arch.as_str() {
            "x86" => 7,
            "x64" => 0x0100_0007,
            "arm64" => 0x0100_000c,
            _ => return None,
        };
        let magic = u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?);
        let (little, fat_stride) = match magic {
            0xfeedface | 0xfeedfacf => (false, 0),
            0xcefaedfe | 0xcffaedfe => (true, 0),
            0xcafebabe => (false, 20),
            0xbebafeca => (true, 20),
            0xcafebabf => (false, 32),
            0xbfbafeca => (true, 32),
            _ => return None,
        };
        let word = |slice: &[u8]| {
            let bytes = slice.try_into().ok()?;
            Some(if little {
                u32::from_le_bytes(bytes)
            } else {
                u32::from_be_bytes(bytes)
            })
        };
        let field = word(bytes.get(4..8)?)?;
        if fat_stride == 0 {
            return Some(field == expected);
        }
        let size = (field as usize).checked_mul(fat_stride)?;
        let table = bytes.get(8..)?.get(..size)?;
        Some(
            table
                .chunks_exact(fat_stride)
                .any(|arch| word(&arch[..4]) == Some(expected)),
        )
    }
}

pub(super) fn is_lwjgl(name: &str) -> bool {
    name.starts_with("org.lwjgl:") || name.starts_with("org.lwjgl.lwjgl:")
}

pub(super) fn module(name: &str) -> &str {
    name.match_indices(':')
        .nth(1)
        .map_or(name, |(end, _)| &name[..end])
}
pub(super) fn classifier(name: &str) -> Option<(&'static str, Option<&str>)> {
    let coordinate = name.split('@').next()?;
    // Mojang's patched FreeType JAR contains only the macos/x64 Mach-O library.
    if coordinate == "org.lwjgl:lwjgl-freetype:3.3.3:natives-macos-patch" {
        return Some(("osx", Some("x64")));
    }
    split_classifier(coordinate.split(':').nth(3)?)
}
pub(super) fn split_classifier(name: &str) -> Option<(&'static str, Option<&str>)> {
    let name = name.strip_prefix("natives-")?;
    let (os, arch) = name
        .split_once('-')
        .map_or((name, None), |(os, arch)| (os, Some(arch)));
    // Other suffixes can denote a vendor, ABI, or distribution. Leave those up to rules.
    if arch.is_some_and(|a| {
        !matches!(
            java::architecture(a),
            "x64" | "x86" | "arm64" | "arm32" | "arm" | "ppc64le" | "riscv64" | "s390x"
        )
    }) {
        return None;
    }
    Some((
        match os {
            "windows" => "windows",
            "linux" => "linux",
            "osx" | "macos" => "osx",
            _ => return None,
        },
        arch,
    ))
}
