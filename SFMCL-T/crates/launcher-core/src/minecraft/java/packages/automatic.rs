use super::*;
use crate::{
    config::Settings,
    minecraft::java::{self, Java},
};

#[cfg(test)]
mod tests;

impl Manager {
    fn automatic_job(&self, major: u32) -> Arc<Job> {
        let job = self.jobs.create(
            JobKind::Other,
            format!("自动安装 Java {major}"),
            &["获取版本信息", "下载与校验", "解压与验证", "登记运行环境"],
        );
        job.set_retry(jobs::Retry::AutoJava { major });
        job
    }

    pub fn retry_automatic(self: &Arc<Self>, major: u32) -> String {
        let job = self.automatic_job(major);
        let id = job.snapshot().id;
        let manager = self.clone();
        tokio::spawn(async move {
            let settings = manager.settings.get();
            let result = manager.automatic(major, &settings, &job).await.map(|_| ());
            job.finish(&result);
        });
        id
    }

    pub async fn select_for_launch(
        &self,
        settings: &Settings,
        required: u32,
        launch: &Arc<Job>,
    ) -> Result<Java> {
        let selected = tokio::select! { biased;
            _ = launch.cancel.cancelled() => bail!(launch.cancellation_message()),
            result = java::select_with_store(
                &self.settings, &settings.java_path, &settings.java_paths, required,
            ) => result,
        };
        let error = match selected {
            Ok(java) => return Ok(java),
            Err(error) if !settings.auto_download_java => return Err(error),
            Err(error) => error,
        };
        launch.log(format!("Java 检查：{error:#}"));
        // An invalid explicit path must not force a download if another JVM works.
        if !settings.java_path.is_empty() {
            let fallback = tokio::select! { biased;
                _ = launch.cancel.cancelled() => bail!(launch.cancellation_message()),
                result = java::select_with_store(&self.settings, "", &settings.java_paths, required) => result,
            };
            if let Ok(java) = fallback {
                launch.log(format!("改用兼容的 Java {}：{}", java.version, java.path));
                return Ok(java);
            }
        }
        ensure!(!launch.cancel.is_cancelled(), launch.cancellation_message());
        launch.step(0, format!("缺少兼容环境，正在自动安装 Java {required}"));
        let installation = self.automatic_job(required);
        launch.log(format!(
            "自动安装 Java 任务：{}",
            installation.snapshot().id
        ));
        let install = self.automatic(required, settings, &installation);
        tokio::pin!(install);
        let result = tokio::select! { biased;
            _ = launch.cancel.cancelled() => {
                installation.cancel_requested();
                // Let the installer release downloads and scratch files before returning.
                install.await
            }
            result = &mut install => result,
        };
        installation.finish(
            &result
                .as_ref()
                .map(|_| ())
                .map_err(|e| anyhow::anyhow!("{e:#}")),
        );
        if installation.cancel.is_cancelled() {
            launch.cancel.cancel();
        }
        ensure!(!launch.cancel.is_cancelled(), launch.cancellation_message());
        let java =
            result.context("自动安装 Java 失败，可在启动器设置关闭自动下载或手动添加 Java")?;
        launch.step(0, "Java 已就绪，继续启动游戏");
        Ok(java)
    }

    async fn automatic(&self, required: u32, settings: &Settings, job: &Arc<Job>) -> Result<Java> {
        job.step(0, "等待 Java 安装并检查是否已有兼容环境");
        let _lock = self.installation_lock(&job.cancel).await?;
        // Another launch or a manual installation may have just registered this JVM.
        if let Ok(java) =
            java::select_with_store(&self.settings, "", &settings.java_paths, required).await
        {
            job.log(format!("复用兼容的 Java：{}", java.path));
            return Ok(java);
        }
        for kind in ["jre", "jdk"] {
            let query = Query {
                major: required,
                architecture: host_architecture().into(),
                package_type: kind.into(),
                distribution: "all".into(),
                version: String::new(),
                page: 0,
            };
            job.step(
                0,
                format!("查询 Java {required} · {} · {kind}", query.architecture),
            );
            let result = self.search(&query, &job.cancel).await?;
            for warning in result.warnings {
                job.log(warning);
            }
            // Temurin provides both official and mirror routes under the source strategy.
            if let Some(package) = preferred_package(result.items) {
                return self.install_package(&query, package, None, job).await;
            }
        }
        bail!(
            "没有适用于当前系统和 {} 架构的 Java {required}，请手动添加 Java",
            host_architecture()
        )
    }
}

fn preferred_package(packages: Vec<Package>) -> Option<Package> {
    let preferred = packages
        .iter()
        .position(|p| p.distribution == "temurin")
        .unwrap_or(0);
    packages.into_iter().nth(preferred)
}
