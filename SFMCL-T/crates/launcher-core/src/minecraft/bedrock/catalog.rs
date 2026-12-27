use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path, time::Duration};

use crate::paths::atomic_write;

const UWP: &str = "https://raw.githubusercontent.com/LiteLDev/LeviLauncher/main/internal/uwpdownload/versions.json";
const GDK: &str = "https://raw.githubusercontent.com/LiteLDev/minecraft-windows-gdk-version-db/main/historical_versions.json";

// Offline index from the two sources above. GDK keeps one Xbox URL per build.
// Only metadata is embedded. The live catalog supplies additional mirrors.
const SNAPSHOT_UWP: &[u8] = include_bytes!("../../../resources/bedrock/uwp.json");
const SNAPSHOT_GDK: &[u8] = include_bytes!("../../../resources/bedrock/gdk.json");

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Build {
    pub id: String,
    pub version: String,
    pub channel: &'static str,
    pub package_type: &'static str,
    #[serde(skip)]
    pub source: Source,
}

#[derive(Debug, Clone)]
pub(super) enum Source {
    Update(uuid::Uuid),
    Xbox { urls: Vec<String>, md5: String },
    Installed,
}

impl Build {
    pub fn new(
        version: &str,
        channel: &'static str,
        package_type: &'static str,
        source: Source,
    ) -> Result<Self> {
        let parts = parse_version(version)?;
        let [major, minor, patch, revision] = parts;
        let version = format!("{major}.{minor}.{patch}.{revision}");
        Ok(Self {
            id: format!("{package_type}:{channel}:{version}"),
            version,
            channel,
            package_type,
            source,
        })
    }

    pub fn preview(&self) -> bool {
        self.channel == "preview"
    }
}

pub(super) fn parse_version(value: &str) -> Result<[u16; 4]> {
    let parts = value
        .split('.')
        .map(str::parse::<u16>)
        .collect::<Result<Vec<_>, _>>()?;
    parts
        .try_into()
        .map_err(|_| anyhow::anyhow!("基岩版版本号格式无效"))
}

pub(super) type Catalog = BTreeMap<String, Build>;

fn uwp(bytes: &[u8]) -> Result<Vec<Build>> {
    let entries: Vec<(String, uuid::Uuid, usize)> = serde_json::from_slice(bytes)?;
    entries
        .into_iter()
        .map(|(number, update, kind)| {
            let channel = ["release", "beta", "preview"]
                .get(kind)
                .context("未知 UWP 渠道")?;
            Build::new(&number, channel, "UWP", Source::Update(update))
        })
        .collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GdkIndex {
    release_versions: Vec<Package>,
    preview_versions: Vec<Package>,
}
#[derive(Deserialize)]
struct Package {
    version: String,
    urls: Vec<String>,
    md5: String,
}

fn gdk(bytes: &[u8]) -> Result<Vec<Build>> {
    let index: GdkIndex = serde_json::from_slice(bytes)?;
    let mut builds = vec![];
    for (channel, packages) in [
        ("release", index.release_versions),
        ("preview", index.preview_versions),
    ] {
        for package in packages {
            let number = package
                .version
                .split_whitespace()
                .last()
                .context("缺少 GDK 版本号")?;
            let [major, minor, patch, revision] = parse_version(number)?;
            let family = if channel == "preview" {
                "minecraftwindowsbeta"
            } else {
                "minecraftuwp"
            };
            let filename = format!(
                "microsoft.{family}_{major}.{minor}.{}.0_x64__8wekyb3d8bbwe.msixvc",
                u32::from(patch) * 100 + u32::from(revision)
            );
            let urls: Vec<_> = package
                .urls
                .into_iter()
                .filter(|value| {
                    let Ok(url) = reqwest::Url::parse(value) else {
                        return false;
                    };
                    matches!(url.scheme(), "http" | "https")
                        && url.username().is_empty()
                        && url.password().is_none()
                        && url.port().is_none()
                        && url.host_str().is_some_and(|host| {
                            host.ends_with(".xboxlive.com") || host.ends_with(".xboxlive.cn")
                        })
                        && url
                            .path()
                            .rsplit('/')
                            .next()
                            .is_some_and(|name| name.eq_ignore_ascii_case(&filename))
                })
                .collect();
            ensure!(
                !urls.is_empty()
                    && package.md5.len() == 32
                    && package.md5.bytes().all(|b| b.is_ascii_hexdigit()),
                "GDK 安装包标识或校验值无效"
            );
            builds.push(Build::new(
                number,
                channel,
                "GDK",
                Source::Xbox {
                    urls,
                    md5: package.md5,
                },
            )?);
        }
    }
    Ok(builds)
}

type Parser = fn(&[u8]) -> Result<Vec<Build>>;
const INDICES: [(&str, &str, Parser, &[u8]); 2] = [
    ("uwp.json", UWP, uwp, SNAPSHOT_UWP),
    ("gdk.json", GDK, gdk, SNAPSHOT_GDK),
];

pub(super) fn load(root: &Path) -> Result<Catalog> {
    let mut catalog = Catalog::new();
    for (filename, _, parse, snapshot) in INDICES {
        for entry in parse(snapshot)? {
            catalog.insert(entry.id.clone(), entry);
        }
        if let Some(entries) = std::fs::read(root.join(filename))
            .ok()
            .and_then(|data| parse(&data).ok())
        {
            for entry in entries {
                catalog.insert(entry.id.clone(), entry);
            }
        }
    }
    Ok(catalog)
}

pub(super) async fn refresh(root: &Path, client: &reqwest::Client) -> Vec<String> {
    let requests = INDICES.map(|(filename, url, parse, _)| async move {
        let response = client
            .get(url)
            .timeout(Duration::from_secs(15))
            .send()
            .await?
            .error_for_status()?;
        let bytes = response.bytes().await?;
        ensure!(!parse(&bytes)?.is_empty(), "版本索引为空");
        atomic_write(&root.join(filename), &bytes)
    });
    let results = futures_util::future::join_all(requests).await;
    ["UWP", "GDK"]
        .into_iter()
        .zip(results)
        .filter_map(|(kind, result)| {
            result
                .err()
                .map(|_| format!("{kind} 更新失败，已使用本地索引"))
        })
        .collect()
}
