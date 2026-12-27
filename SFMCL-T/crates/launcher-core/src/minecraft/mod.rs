pub mod arguments;
mod authlib_injector;
#[cfg(windows)]
pub mod bedrock;
pub mod commands;
pub mod crash;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
pub mod detached;
pub mod download_source;
pub mod installer;
pub mod java;
pub mod launch;
mod loader_sources;
pub mod loaders;
pub mod loader_modify;
mod offline_lan;
pub mod offline_skin;
pub mod process;
pub mod quick_play;
pub mod version_settings;
pub mod versions;
pub mod window;
