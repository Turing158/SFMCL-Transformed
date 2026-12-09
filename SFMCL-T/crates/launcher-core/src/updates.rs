use anyhow::{bail, Context, Result};
use reqwest::{Client, StatusCode};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::time::Duration;

pub mod install;

pub const RELEASES_URL: &str =
    "https://api.github.com/repos/Turing158/SFMCL-Transformed/releases?per_page=1";

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(
    tag = "status",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum UpdateCheck {
    Unpublished {
        current_version: String,
    },
    Latest {
        current_version: String,
        latest_version: String,
    },
    Available {
        current_version: String,
        latest_version: String,
        html_url: String,
    },
}

#[derive(Debug, Deserialize)]
struct Release {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Asset {
    pub name: String,
    pub browser_download_url: String,
    pub size: u64,
    pub digest: Option<String>,
}

#[derive(Clone, Copy)]
pub enum Package {
    WindowsInstaller,
    WindowsSingle,
    Deb,
    Dmg,
}

impl Package {
    fn asset_name(self, version: &Version, arch: &str) -> Result<String> {
        let platform_suffix = match (self, arch) {
            (Self::WindowsInstaller, "x64" | "x86") => format!("{arch}_installer.exe"),
            (Self::WindowsSingle, "x64" | "x86") => format!("{arch}.exe"),
            (Self::Deb, "x64" | "arm64") => format!("linux_{arch}.deb"),
            (Self::Dmg, "x64" | "arm64") => format!("macos_{arch}.dmg"),
            _ => bail!("暂不支持此架构的自动更新"),
        };
        Ok(format!(
            "{}_v{version}_{platform_suffix}",
            crate::brand::PRODUCT_NAME
        ))
    }
}

/// Resolve again on the backend; the UI never supplies an executable URL.
pub async fn resolve_asset(
    client: &Client,
    version: &str,
    package: Package,
    arch: &str,
) -> Result<Asset> {
    let releases = fetch_releases(client, RELEASES_URL).await?;
    let release = releases.first().context("尚无发布版本")?;
    let version = parse_version(version)?;
    if parse_version(&release.tag_name)? != version {
        bail!("发布版本已变化，请重新检测更新");
    }
    if !version
        .cmp_precedence(&parse_version(env!("CARGO_PKG_VERSION"))?)
        .is_gt()
    {
        bail!("该版本无需更新");
    }
    select_asset(release, package, arch)
}

fn select_asset(release: &Release, package: Package, arch: &str) -> Result<Asset> {
    let name = package.asset_name(&parse_version(&release.tag_name)?, arch)?;
    let matches: Vec<_> = release
        .assets
        .iter()
        .filter(|asset| asset.name == name)
        .collect();
    if matches.len() != 1 {
        bail!("发布中缺少唯一匹配的更新文件：{name}");
    }
    let asset = matches[0];
    let url = reqwest::Url::parse(&asset.browser_download_url)?;
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || !url
            .path()
            .starts_with("/Turing158/SFMCL-Transformed/releases/download/")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || asset.size == 0
    {
        bail!("发布文件的来源或大小无效");
    }
    asset.sha256()?;
    Ok(asset.clone())
}

impl Asset {
    pub fn sha256(&self) -> Result<String> {
        let hash = self
            .digest
            .as_deref()
            .and_then(|value| value.strip_prefix("sha256:"))
            .filter(|hash| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .context("发布文件缺少 GitHub SHA-256 校验信息，请重新上传发布文件")?;
        Ok(hash.to_ascii_lowercase())
    }
}

pub async fn check(client: &Client, current_version: &str) -> Result<UpdateCheck> {
    let releases = fetch_releases(client, RELEASES_URL).await?;
    compare_release(current_version, releases.first())
}

async fn fetch_releases(client: &Client, url: &str) -> Result<Vec<Release>> {
    let response = client
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .header("Cache-Control", "no-cache")
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                anyhow::anyhow!("检测更新超时，请稍后重试")
            } else {
                anyhow::anyhow!("无法连接 GitHub，请检查网络后重试：{error}")
            }
        })?;
    if matches!(
        response.status(),
        StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS
    ) {
        bail!("GitHub 请求受限，请稍后重试");
    }
    response
        .error_for_status()
        .context("GitHub 更新接口请求失败")?
        .json()
        .await
        .context("GitHub 返回的发布信息无效")
}

fn parse_version(value: &str) -> Result<Version> {
    let value = value.trim();
    Version::parse(value.strip_prefix(['v', 'V']).unwrap_or(value))
        .with_context(|| format!("无法识别版本号：{value}"))
}

fn compare_release(current_version: &str, release: Option<&Release>) -> Result<UpdateCheck> {
    let current = parse_version(current_version)?;
    let Some(release) = release else {
        return Ok(UpdateCheck::Unpublished {
            current_version: current_version.into(),
        });
    };
    let latest = parse_version(&release.tag_name)?;
    let latest_version = latest.to_string();
    if latest.cmp_precedence(&current).is_gt() {
        Ok(UpdateCheck::Available {
            current_version: current_version.into(),
            latest_version,
            html_url: release.html_url.clone(),
        })
    } else {
        Ok(UpdateCheck::Latest {
            current_version: current_version.into(),
            latest_version,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::get, Router};

    fn release(tag: &str) -> Release {
        Release {
            tag_name: tag.into(),
            html_url: format!("https://github.com/Turing158/SFMCL-Transformed/releases/tag/{tag}"),
            assets: vec![],
        }
    }

    #[test]
    fn compares_version_numbers_instead_of_text() {
        let result = compare_release("0.9.0", Some(&release("v0.10.0"))).unwrap();
        assert!(
            matches!(&result, UpdateCheck::Available { latest_version, .. } if latest_version == "0.10.0")
        );
        let json = serde_json::to_value(result).unwrap();
        assert_eq!(json["currentVersion"], "0.9.0");
        assert_eq!(json["status"], "available");
        assert!(json["htmlUrl"].as_str().unwrap().ends_with("/v0.10.0"));
    }

    #[test]
    fn equal_or_older_releases_do_not_offer_a_downgrade() {
        for tag in ["0.1.0", "v0.1.0", "V0.1.0", "0.0.9"] {
            assert!(matches!(
                compare_release("0.1.0", Some(&release(tag))).unwrap(),
                UpdateCheck::Latest { .. }
            ));
        }
    }

    #[test]
    fn respects_prerelease_precedence_and_ignores_build_metadata() {
        for (current, tag, newer) in [
            ("0.1.0-beta.2", "v0.1.0-beta.10", true),
            ("0.1.0-beta.10", "v0.1.0", true),
            ("0.1.0", "v0.1.0-rc.1", false),
            ("0.1.0", "v0.2.0-beta.1", true),
            ("0.1.0+build.1", "0.1.0+build.2", false),
        ] {
            let result = compare_release(current, Some(&release(tag))).unwrap();
            assert_eq!(matches!(result, UpdateCheck::Available { .. }), newer);
        }
    }

    #[test]
    fn distinguishes_no_releases_from_latest() {
        assert_eq!(
            compare_release("0.1.0", None).unwrap(),
            UpdateCheck::Unpublished {
                current_version: "0.1.0".into()
            }
        );
    }

    #[test]
    fn invalid_versions_fail_instead_of_claiming_latest() {
        assert!(compare_release("0.1.0", Some(&release("nightly"))).is_err());
        assert!(compare_release("invalid", None).is_err());
    }

    #[test]
    fn selects_exact_edition_architecture_and_requires_trusted_digest() {
        use Package::*;
        let version = "v2.0.0-rc.1";
        let mut value = release(version);
        let variants = [
            (WindowsSingle, "x64", "x64.exe"),
            (WindowsSingle, "x86", "x86.exe"),
            (WindowsInstaller, "x64", "x64_installer.exe"),
            (WindowsInstaller, "x86", "x86_installer.exe"),
            (Deb, "x64", "linux_x64.deb"),
            (Deb, "arm64", "linux_arm64.deb"),
            (Dmg, "x64", "macos_x64.dmg"),
            (Dmg, "arm64", "macos_arm64.dmg"),
        ];
        for (_, _, suffix) in variants {
            let name = format!("SFMCL-T_{version}_{suffix}");
            value.assets.push(Asset {
                browser_download_url: format!("https://github.com/Turing158/SFMCL-Transformed/releases/download/{version}/{name}"),
                name,
                size: 10,
                digest: Some(format!("sha256:{}", "ab".repeat(32))),
            });
        }
        for (package, arch, suffix) in variants {
            assert_eq!(
                select_asset(&value, package, arch).unwrap().name,
                format!("SFMCL-T_{version}_{suffix}")
            );
        }
        assert!(select_asset(&value, WindowsInstaller, "arm64").is_err());
        assert!(select_asset(&value, Deb, "x86").is_err());
        assert!(select_asset(&value, Dmg, "x86").is_err());
        let linux = value.assets.remove(4);
        assert!(select_asset(&value, Deb, "x64").is_err());
        value.assets[6].digest = None;
        assert!(select_asset(&value, Dmg, "arm64").is_err());
        let mut untrusted = linux.clone();
        untrusted.browser_download_url = "https://example.com/other.deb".into();
        value.assets.push(untrusted);
        assert!(select_asset(&value, Deb, "x64").is_err());
        value.assets.push(linux);
        assert!(select_asset(&value, Deb, "x64").is_err());
    }

    #[tokio::test]
    async fn reads_the_releases_array_and_handles_github_errors() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, Router::new()
                .route("/releases", get(|| async {
                    axum::Json(serde_json::json!([
                        { "tag_name": "v0.2.0", "html_url": "https://github.com/Turing158/SFMCL-Transformed/releases/tag/v0.2.0" }
                    ]))
                }))
                .route("/empty", get(|| async { axum::Json(serde_json::json!([])) }))
                .route("/limited", get(|| async { StatusCode::TOO_MANY_REQUESTS }))
                .route("/forbidden", get(|| async { StatusCode::FORBIDDEN }))
                .route("/failed", get(|| async { StatusCode::INTERNAL_SERVER_ERROR }))
                .route("/invalid", get(|| async { axum::Json(serde_json::json!({ "message": "invalid" })) }))
            ).await.unwrap();
        });
        let client = crate::http_client().unwrap();
        let base = format!("http://{address}");
        let releases = fetch_releases(&client, &format!("{base}/releases?per_page=1"))
            .await
            .unwrap();
        assert!(matches!(
            compare_release("0.1.0", releases.first()).unwrap(),
            UpdateCheck::Available { .. }
        ));
        assert!(fetch_releases(&client, &format!("{base}/empty"))
            .await
            .unwrap()
            .is_empty());
        for path in ["limited", "forbidden"] {
            assert!(fetch_releases(&client, &format!("{base}/{path}"))
                .await
                .unwrap_err()
                .to_string()
                .contains("请求受限"));
        }
        for path in ["failed", "invalid"] {
            assert!(fetch_releases(&client, &format!("{base}/{path}"))
                .await
                .is_err());
        }
        server.abort();
    }
}
