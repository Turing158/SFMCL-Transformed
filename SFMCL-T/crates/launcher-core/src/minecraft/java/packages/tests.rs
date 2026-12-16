use super::*;
use std::io::Write;
fn query() -> Query {
    Query {
        major: 21,
        architecture: "x64".into(),
        package_type: "jre".into(),
        distribution: "all".into(),
        version: String::new(),
        page: 0,
    }
}
#[test]
fn vendor_queries_map_architectures_platforms_and_pagination() {
    let mut q = query();
    let zulu = search_url(&q, "zulu", "windows").unwrap();
    assert!(zulu.as_str().contains("page=1"));
    assert!(zulu.as_str().contains("archive_type=zip"));
    q.architecture = "arm64".into();
    q.page = 2;
    let zulu = search_url(&q, "zulu", "macos").unwrap();
    assert!(zulu.as_str().contains("arch=arm"));
    assert!(zulu.as_str().contains("hw_bitness=64"));
    let temurin = search_url(&q, "temurin", "macos").unwrap();
    assert!(temurin.as_str().contains("architecture=aarch64"));
    assert!(temurin.as_str().contains("os=mac"));
    assert!(temurin.as_str().contains("page=2"));
    q.version = "21.0.11".into();
    let url = search_url(&q, "temurin", "windows").unwrap();
    assert!(url.path().contains("21.0.11,21.0.12)"));
}
#[test]
fn rejects_untrusted_downloads_file_names_and_filters() {
    for url in [
        "https://cdn.azul.com.evil.test/zulu/bin/java.zip",
        "https://user@cdn.azul.com/zulu/bin/java.zip",
        "http://cdn.azul.com/zulu/bin/java.zip",
    ] {
        assert!(checked_url(&json!(url), "zulu").is_err());
    }
    for name in ["../java.zip", "C:\\java.zip", "java.msi"] {
        assert!(file_name(&json!(name)).is_err());
    }
    let mut q = query();
    q.architecture = "../x64".into();
    assert!(q.validate().is_err());
    q = query();
    q.distribution = "evil".into();
    assert!(q.validate().is_err());
}
#[test]
fn temurin_packages_keep_official_hash_size_and_identity() {
    assert!(version_key("21.0.13.1+2-LTS") > version_key("21+35-LTS"));
    let rows = vec![
        json!({"version_data":{"major":21,"openjdk_version":"21.0.13+8"},"binaries":[{"package":{"name":"OpenJDK21U-jre_x64_windows_hotspot_21.0.13_8.zip","link":"https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13%2B8/OpenJDK21U-jre_x64_windows_hotspot_21.0.13_8.zip","checksum":"a".repeat(64),"size":123}}]}),
    ];
    let values = parse_temurin(&rows, &query()).unwrap();
    assert_eq!(values[0].sha256.as_deref(), Some("a".repeat(64).as_str()));
    assert_eq!(values[0].size, Some(123));
    assert!(!serde_json::to_string(&values[0])
        .unwrap()
        .contains("github.com"));
    let mut q = query();
    q.major = 17;
    assert!(parse_temurin(&rows, &q).is_err());
}
fn scratch() -> tempfile::TempDir {
    let base =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/tmp/java-packages-tests");
    std::fs::create_dir_all(&base).unwrap();
    tempfile::tempdir_in(base).unwrap()
}
#[test]
fn zip_extracts_regular_files_and_obeys_cancellation() {
    let tmp = scratch();
    let path = tmp.path().join("java.zip");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
    zip.start_file("jdk/bin/java.exe", zip::write::SimpleFileOptions::default())
        .unwrap();
    zip.write_all(b"java fixture").unwrap();
    zip.finish().unwrap();
    let root = tmp.path().join("runtime");
    install::extract(&path, &root, &CancellationToken::new()).unwrap();
    assert_eq!(
        std::fs::read(root.join("jdk/bin/java.exe")).unwrap(),
        b"java fixture"
    );
    let token = CancellationToken::new();
    token.cancel();
    assert!(install::extract(&path, &tmp.path().join("cancelled"), &token).is_err());
}
#[test]
fn zip_rejects_traversal_and_links() {
    let tmp = scratch();
    let path = tmp.path().join("bad.zip");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
    zip.start_file("../outside", zip::write::SimpleFileOptions::default())
        .unwrap();
    zip.write_all(b"outside").unwrap();
    zip.finish().unwrap();
    assert!(install::extract(
        &path,
        &tmp.path().join("runtime"),
        &CancellationToken::new()
    )
    .is_err());
    assert!(!tmp.path().join("outside").exists());
}
#[test]
fn tar_links_must_remain_inside_the_runtime() {
    let tmp = scratch();
    let path = tmp.path().join("bad.tar.gz");
    let encoder = flate2::write::GzEncoder::new(
        std::fs::File::create(&path).unwrap(),
        flate2::Compression::default(),
    );
    let mut tar = tar::Builder::new(encoder);
    let mut header = tar::Header::new_gnu();
    header.set_entry_type(tar::EntryType::Symlink);
    header.set_size(0);
    header.set_mode(0o777);
    tar.append_link(&mut header, "jdk/lib/escape", "../../../../outside")
        .unwrap();
    tar.into_inner().unwrap().finish().unwrap();
    assert!(install::extract(
        &path,
        &tmp.path().join("runtime"),
        &CancellationToken::new()
    )
    .is_err());
}
#[tokio::test]
async fn empty_runtime_cannot_be_registered() {
    let tmp = scratch();
    assert!(install::inspect(tmp.path(), &query()).await.is_err());
}

#[tokio::test]
async fn cancelled_queued_installation_creates_no_runtime_or_saved_path() {
    let tmp = scratch();
    let settings = Arc::new(ConfigStore::open(tmp.path()).unwrap());
    let downloads = DownloadManager::open(&tmp.path().join("downloads"), 1).unwrap();
    let jobs = Arc::new(Jobs::default());
    let manager =
        Manager::new(downloads, jobs.clone(), settings.clone(), tmp.path().into()).unwrap();
    let lock = manager.installation.lock().await;
    let job = jobs.create(
        JobKind::Other,
        "Java cancellation".into(),
        &["查询", "下载", "解压", "登记"],
    );
    job.cancel.cancel();
    assert!(manager
        .run(&query(), "not-a-package", None, &job)
        .await
        .is_err());
    drop(lock);
    assert!(settings.get().java_paths.is_empty());
    assert!(!tmp.path().join("runtimes").exists());
}

#[tokio::test]
#[ignore = "downloads and executes official Java archives in an isolated temporary profile"]
async fn live_installation_and_reuse_with_official_and_mirror_strategies() {
    for (vendor, mode) in [
        (
            "zulu",
            crate::minecraft::download_source::MinecraftDownloadSource::Official,
        ),
        (
            "temurin",
            crate::minecraft::download_source::MinecraftDownloadSource::Bmclapi,
        ),
    ] {
        let tmp = scratch();
        let settings = Arc::new(ConfigStore::open(tmp.path()).unwrap());
        let downloads = DownloadManager::open(&tmp.path().join("downloads"), 4).unwrap();
        downloads.sources().set_mode(mode);
        let jobs = Arc::new(Jobs::default());
        let manager = Arc::new(
            Manager::new(downloads, jobs.clone(), settings.clone(), tmp.path().into()).unwrap(),
        );
        let mut query = query();
        query.distribution = vendor.into();
        query.architecture = host_architecture().into();
        let result = manager.list(&query).await.unwrap();
        let package = result.items.first().expect("a Java 21 package");
        println!("{vendor}: {}", package.name);
        for _ in 0..2 {
            let id = manager
                .start(query.clone(), package.id.clone(), None)
                .unwrap();
            let job = jobs.get(&id).unwrap();
            let wait = async {
                loop {
                    let snapshot = job.snapshot();
                    if snapshot.status.terminal() {
                        assert_eq!(
                            snapshot.status,
                            crate::downloads::Status::Completed,
                            "{:?}",
                            snapshot.error
                        );
                        break;
                    }
                    if snapshot.status == crate::downloads::Status::Failed {
                        job.cancel.cancel();
                    }
                    tokio::time::sleep(Duration::from_millis(150)).await;
                }
            };
            if tokio::time::timeout(Duration::from_secs(180), wait)
                .await
                .is_err()
            {
                job.cancel.cancel();
                while !job.snapshot().clearable {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                panic!("Java installation timed out: {:?}", job.snapshot().error);
            }
        }
        assert_eq!(settings.get().java_paths.len(), 1);
        assert!(!std::fs::read_dir(tmp.path().join("runtimes"))
            .unwrap()
            .any(|e| e
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".java-install-")));
    }
}

#[tokio::test]
#[ignore = "downloads Linux and macOS Java archives and verifies extraction without executing them"]
async fn live_unix_packages_extract_without_profile_links() {
    for platform in ["linux", "macos"] {
        let tmp = scratch();
        let client = crate::http_client().unwrap();
        let q = query();
        let url = search_url(&q, "temurin", platform).unwrap();
        let rows = client
            .get(url)
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        let mut packages = parse_temurin(rows.as_array().unwrap(), &q).unwrap();
        packages.sort_by_key(|p| std::cmp::Reverse(version_key(&p.version)));
        let package = packages.first().unwrap();
        println!("{platform}: {}", package.name);
        let manager = DownloadManager::open(&tmp.path().join("downloads"), 4).unwrap();
        manager
            .sources()
            .set_mode(crate::minecraft::download_source::MinecraftDownloadSource::Bmclapi);
        let spec = DownloadSpec {
            url: package.url.clone(),
            path: package.name.clone(),
            size: package.size,
            sha1: None,
            sha256: package.sha256.clone(),
            sha512: None,
        };
        let id = manager
            .enqueue("Unix Java archive".into(), tmp.path().into(), vec![spec])
            .await
            .unwrap();
        let cancel = CancellationToken::new();
        let wait = manager.wait(&id, &cancel);
        let result = tokio::time::timeout(Duration::from_secs(180), wait).await;
        if result.is_err() {
            cancel.cancel();
            manager.cancel(&id).await.unwrap();
            panic!("Unix Java download timed out");
        }
        result.unwrap().unwrap();
        install::extract(
            &tmp.path().join(&package.name),
            &tmp.path().join("runtime"),
            &CancellationToken::new(),
        )
        .unwrap();
        fn check(path: &std::path::Path) -> bool {
            assert!(!std::fs::symlink_metadata(path)
                .unwrap()
                .file_type()
                .is_symlink());
            if path.is_dir() {
                return std::fs::read_dir(path)
                    .unwrap()
                    .map(|e| check(&e.unwrap().path()))
                    .fold(false, |a, b| a || b);
            }
            path.file_name().unwrap() == "java"
        }
        assert!(check(&tmp.path().join("runtime")));
        manager.clear(&id).await.unwrap();
    }
}

#[test]
fn only_managed_saved_runtimes_are_shared_with_independent_games() {
    let tmp = scratch();
    let settings = ConfigStore::open(tmp.path()).unwrap();
    let managed = tmp
        .path()
        .join("runtimes/zulu/bin/java.exe")
        .to_string_lossy()
        .into_owned();
    settings
        .update(|s| {
            s.java_paths = vec![
                managed.clone(),
                tmp.path()
                    .join("external/bin/java.exe")
                    .to_string_lossy()
                    .into_owned(),
            ];
        })
        .unwrap();
    assert_eq!(managed_paths(&settings), vec![managed]);
}

#[test]
fn extraction_preserves_internal_tar_links() {
    let tmp = scratch();
    let path = tmp.path().join("java.tar.gz");
    let encoder = flate2::write::GzEncoder::new(
        std::fs::File::create(&path).unwrap(),
        flate2::Compression::default(),
    );
    let mut tar = tar::Builder::new(encoder);
    let mut header = tar::Header::new_gnu();
    header.set_size(4);
    header.set_mode(0o755);
    header.set_cksum();
    tar.append_data(&mut header, "jdk/bin/java", &b"java"[..])
        .unwrap();
    let mut header = tar::Header::new_gnu();
    header.set_entry_type(tar::EntryType::Symlink);
    header.set_size(0);
    header.set_mode(0o777);
    tar.append_link(&mut header, "jdk/linked-bin", "bin")
        .unwrap();
    let mut header = tar::Header::new_gnu();
    header.set_entry_type(tar::EntryType::Symlink);
    header.set_size(0);
    header.set_mode(0o777);
    tar.append_link(&mut header, "jdk/bin/java-link", "java")
        .unwrap();
    tar.into_inner().unwrap().finish().unwrap();
    let output = tmp.path().join("runtime");
    install::extract(&path, &output, &CancellationToken::new()).unwrap();
    assert_eq!(
        std::fs::read(output.join("jdk/bin/java-link")).unwrap(),
        b"java"
    );
    assert_eq!(
        std::fs::read(output.join("jdk/linked-bin/java-link")).unwrap(),
        b"java"
    );
}
