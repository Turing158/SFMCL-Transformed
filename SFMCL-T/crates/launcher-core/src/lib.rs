pub mod accounts;
pub mod brand;
pub mod config;
pub mod download_sources;
pub mod downloads;
pub mod game_directories;
pub mod home_content;
pub mod jobs;
pub mod local_data;
pub mod minecraft;
pub mod multiplayer;
pub mod notices;
pub mod paths;
pub mod proxy;
pub mod resources;
pub mod updates;
pub mod vault;

pub fn http_client() -> anyhow::Result<reqwest::Client> {
    Ok(http_client_builder().build()?)
}

pub(crate) fn http_client_builder() -> reqwest::ClientBuilder {
    proxy::apply(reqwest::Client::builder())
        .redirect(download_sources::download_redirects())
        .user_agent(concat!(
            "SFMCL-T/",
            env!("CARGO_PKG_VERSION"),
            " (Rust; https://github.com/Turing158/StarFall-Minecraft-Launcher)"
        ))
        .connect_timeout(std::time::Duration::from_secs(15))
        .read_timeout(std::time::Duration::from_secs(30))
}
