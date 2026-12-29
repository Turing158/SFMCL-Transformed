use super::{powershell, Manager, Preferences};
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;

impl Preferences {
    pub(super) fn is_managed(&self) -> bool {
        // Before customization only an installation could set a name.
        self.managed.unwrap_or(self.name.is_some())
    }
}

impl Manager {
    pub async fn customize(&self, id: &str, name: &str, icon: Option<String>) -> Result<Value> {
        let name = name.trim();
        ensure!(
            !name.is_empty() && name.chars().count() <= 80 && !name.chars().any(char::is_control),
            "版本名称应为 1 至 80 个可显示字符"
        );
        if let Some(data) = &icon {
            ensure!(data.len() <= 128 * 1024, "版本图标过大");
            let encoded = data
                .strip_prefix("data:image/png;base64,")
                .context("请选择 PNG 图标")?;
            let png = STANDARD.decode(encoded).context("无法读取版本图标")?;
            ensure!(
                png.starts_with(b"\x89PNG\r\n\x1a\n")
                    && png.get(12..24) == Some(&b"IHDR\0\0\0\x80\0\0\0\x80"[..]),
                "图标应为 128×128 PNG"
            );
        }
        self.installed_package(id).await?;
        self.save_display(id, name, icon).await?;
        Ok(Value::Null)
    }

    async fn save_display(&self, id: &str, name: &str, icon: Option<String>) -> Result<()> {
        self.update(id, |prefs| {
            prefs.managed = Some(prefs.is_managed());
            prefs.name = Some(name.to_owned());
            prefs.icon = icon;
        })
        .await
    }

    pub async fn uninstall(&self, id: &str) -> Result<Value> {
        let _guard = self
            .deployment
            .try_lock()
            .context("已有基岩版任务，请等待其结束")?;
        // Only use the package full name from a fresh Windows scan.
        let package = self.installed_package(id).await?;
        powershell(include_str!("uninstall.ps1"), &package.full_name).await?;
        self.update(id, |prefs| *prefs = Preferences::default())
            .await
            .context("游戏已卸载，但清除显示设置失败")?;
        Ok(Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn display_changes_keep_legacy_source_and_favorites() -> Result<()> {
        let dir = tempfile::tempdir()?;
        std::fs::write(
            dir.path().join("preferences.json"),
            r#"{"a":{"name":"old"},"b":{"favorite":true}}"#,
        )?;
        let manager = Manager::new(dir.path().into())?;
        for id in ["a", "b"] {
            manager
                .save_display(id, "custom", Some("icon".into()))
                .await?;
        }
        let reopened = Manager::new(dir.path().into())?;
        let prefs = reopened.preferences.lock().await;
        assert!(prefs["a"].is_managed());
        assert!(!prefs["b"].is_managed());
        assert!(prefs["b"].favorite);
        assert_eq!(prefs["b"].icon.as_deref(), Some("icon"));
        assert_eq!(prefs["b"].name.as_deref(), Some("custom"));
        Ok(())
    }

    #[tokio::test]
    async fn invalid_edits_and_concurrent_deployment_are_rejected() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let manager = Manager::new(dir.path().into())?;
        assert!(manager.customize("a", " ", None).await.is_err());
        assert!(manager
            .customize("a", "test", Some("bad".into()))
            .await
            .is_err());
        let _guard = manager.deployment.lock().await;
        assert!(manager.uninstall("a").await.is_err());
        Ok(())
    }
}
