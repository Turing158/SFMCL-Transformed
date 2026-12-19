use super::*;

fn manager(tmp: &tempfile::TempDir) -> Manager {
    Manager::new(
        DownloadManager::open(&tmp.path().join("downloads"), 1).unwrap(),
        Arc::new(Jobs::default()),
        Arc::new(ConfigStore::open(tmp.path()).unwrap()),
        tmp.path().into(),
    )
    .unwrap()
}

#[test]
fn older_settings_enable_automatic_java_and_keep_an_explicit_opt_out() {
    assert!(
        serde_json::from_value::<Settings>(json!({}))
            .unwrap()
            .auto_download_java
    );
    let settings: Settings = serde_json::from_value(json!({"autoDownloadJava": false})).unwrap();
    assert!(!settings.auto_download_java);
    let version = crate::minecraft::version_settings::VersionSettings {
        use_global: false,
        independent_groups: None,
        settings: Default::default(),
    };
    assert!(!version.resolve(&settings).auto_download_java);
}

#[test]
fn automatic_choice_prefers_the_newest_mirrored_distribution() {
    let package = |vendor: &str, version: &str| Package {
        id: version.into(),
        distribution: vendor.into(),
        version: version.into(),
        major: 21,
        architecture: "x64".into(),
        package_type: "jre".into(),
        name: "runtime.zip".into(),
        size: None,
        url: String::new(),
        sha256: None,
    };
    let chosen = preferred_package(vec![
        package("zulu", "21.0.14"),
        package("temurin", "21.0.13+2"),
        package("temurin", "21.0.12+1"),
    ])
    .unwrap();
    assert_eq!(chosen.version, "21.0.13+2");
    assert_eq!(
        preferred_package(vec![package("zulu", "21.0.14")])
            .unwrap()
            .distribution,
        "zulu"
    );
    assert!(preferred_package(vec![]).is_none());
}

#[tokio::test]
async fn disabled_automatic_java_preserves_the_error_without_creating_installations() {
    let tmp = super::super::tests::scratch();
    let manager = manager(&tmp);
    let mut settings = manager.settings.get();
    settings.auto_download_java = false;
    settings.java_path = tmp
        .path()
        .join("missing-java.exe")
        .to_string_lossy()
        .into_owned();
    let launch = manager
        .jobs
        .create(JobKind::Launch, "launch".into(), &["Java"]);
    let error = manager
        .select_for_launch(&settings, 21, &launch)
        .await
        .unwrap_err();
    assert!(format!("{error:#}").contains("Java"));
    assert_eq!(manager.jobs.snapshots().len(), 1);
    assert!(manager.downloads.snapshots().await.is_empty());
    assert!(!tmp.path().join("runtimes").exists());
}

#[tokio::test]
async fn cancelled_launch_never_starts_an_installation() {
    let tmp = super::super::tests::scratch();
    let manager = manager(&tmp);
    let launch = manager
        .jobs
        .create(JobKind::Launch, "launch".into(), &["Java"]);
    launch.cancel_requested();
    let error = manager
        .select_for_launch(&manager.settings.get(), 21, &launch)
        .await
        .unwrap_err();
    assert!(error.to_string().contains("启动已取消"));
    assert_eq!(manager.jobs.snapshots().len(), 1);
    assert!(!tmp.path().join("runtimes").exists());
}

#[tokio::test]
async fn manual_and_automatic_managers_serialize_and_allow_cancelling_the_wait() {
    let tmp = super::super::tests::scratch();
    let first = manager(&tmp);
    let second = manager(&tmp);
    let cancel = CancellationToken::new();
    let lock = first.installation_lock(&cancel).await.unwrap();
    let waiting = second.installation_lock(&cancel);
    tokio::pin!(waiting);
    assert!(
        tokio::time::timeout(Duration::from_millis(200), &mut waiting)
            .await
            .is_err()
    );
    cancel.cancel();
    assert!(waiting.await.is_err());
    drop(lock);
    assert!(second
        .installation_lock(&CancellationToken::new())
        .await
        .is_ok());
}

#[tokio::test]
async fn cancelling_either_queued_automatic_installation_or_launch_stops_both() {
    for cancel_installation in [false, true] {
        let tmp = super::super::tests::scratch();
        let manager = manager(&tmp);
        let lock = manager
            .installation_lock(&CancellationToken::new())
            .await
            .unwrap();
        let mut settings = manager.settings.get();
        settings.java_path = tmp
            .path()
            .join("missing-java.exe")
            .to_string_lossy()
            .into_owned();
        let launch = manager
            .jobs
            .create(JobKind::Launch, "launch".into(), &["Java"]);
        let prepare = manager.select_for_launch(&settings, 100, &launch);
        tokio::pin!(prepare);
        let cancel = async {
            loop {
                if let Some(job) = manager
                    .jobs
                    .snapshots()
                    .iter()
                    .find(|j| j.id != launch.snapshot().id)
                {
                    if cancel_installation {
                        manager.jobs.get(&job.id).unwrap().cancel_requested();
                    } else {
                        launch.cancel_requested();
                    }
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        let result = tokio::time::timeout(Duration::from_secs(15), async {
            tokio::select! {
                result = &mut prepare => panic!("Installation should wait for the lock: {result:?}"),
                _ = cancel => prepare.await,
            }
        }).await.unwrap();
        assert!(result.unwrap_err().to_string().contains("启动已取消"));
        assert!(launch.cancel.is_cancelled());
        let installation = manager
            .jobs
            .snapshots()
            .into_iter()
            .find(|j| j.id != launch.snapshot().id)
            .unwrap();
        assert_eq!(installation.status, crate::downloads::Status::Cancelled);
        assert!(installation.clearable);
        assert!(manager.downloads.snapshots().await.is_empty());
        assert!(manager.settings.get().java_paths.is_empty());
        assert!(!tmp.path().join("runtimes").exists());
        drop(lock);
    }
}

#[tokio::test]
#[ignore = "downloads and executes Java 26; requires no compatible system JVM"]
async fn live_missing_java_is_installed_for_launch_and_reused_without_downloading_again() {
    use crate::minecraft::download_source::MinecraftDownloadSource;
    let required = std::env::var("SFMCL_TEST_AUTO_JAVA_MAJOR")
        .unwrap_or_else(|_| "26".into())
        .parse::<u32>()
        .unwrap();
    assert!(
        java::select("", &[], required).await.is_err(),
        "Choose a Java major newer than the locally installed JVMs"
    );
    let tmp = super::super::tests::scratch();
    let manager = manager(&tmp);
    let mode = match std::env::var("SFMCL_TEST_AUTO_JAVA_SOURCE").as_deref() {
        Ok("official") => MinecraftDownloadSource::Official,
        Ok("auto") => MinecraftDownloadSource::Auto,
        _ => MinecraftDownloadSource::Bmclapi,
    };
    let settings = manager
        .settings
        .update(|s| {
            s.minecraft_download_source = mode;
            s.java_path = tmp
                .path()
                .join("missing-java.exe")
                .to_string_lossy()
                .into_owned();
        })
        .unwrap();
    let launch = manager
        .jobs
        .create(JobKind::Launch, "launch".into(), &["Java"]);
    let prepare = manager.select_for_launch(&settings, required, &launch);
    tokio::pin!(prepare);
    let result = tokio::select! {
        result = &mut prepare => result,
        _ = async {
            let deadline = tokio::time::Instant::now() + Duration::from_secs(180);
            loop {
                if tokio::time::Instant::now() > deadline || manager.downloads.snapshots().await
                    .iter().any(|s| s.status == crate::downloads::Status::Failed) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        } => {
            launch.cancel_requested();
            let cleanup = prepare.await;
            panic!("Installation timed out or transfer failed: {cleanup:?}");
        }
    };
    let java = result.unwrap();
    assert_eq!(java.major, required);
    assert_eq!(java.architecture, host_architecture());
    assert!(std::path::Path::new(&java.path).starts_with(tmp.path().join("runtimes")));
    assert_eq!(manager.settings.get().java_paths, vec![java.path.clone()]);
    assert_eq!(manager.settings.get().java_path, settings.java_path);
    assert!(java::command(&java.path)
        .arg("-version")
        .output()
        .await
        .unwrap()
        .status
        .success());
    let installation = manager
        .jobs
        .snapshots()
        .into_iter()
        .find(|j| j.title.starts_with("自动安装"))
        .unwrap();
    assert_eq!(installation.status, crate::downloads::Status::Completed);
    assert!(!launch.snapshot().non_cancellable);

    let again = manager
        .jobs
        .create(JobKind::Launch, "launch again".into(), &["Java"]);
    let selected = manager
        .select_for_launch(&settings, required, &again)
        .await
        .unwrap();
    assert_eq!(selected.path, java.path);
    assert_eq!(manager.jobs.snapshots().len(), 3);
    assert!(manager.downloads.snapshots().await.is_empty());
    launch.cancel_requested();
    assert!(launch.cancel.is_cancelled());
    println!("Automatically installed and executed Java {} ({}) with {mode:?}; reused it without another install; launch remains cancellable", java.version, java.architecture);
}
