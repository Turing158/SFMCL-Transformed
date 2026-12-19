use super::*;
use crate::{config::ConfigStore, downloads::DownloadManager, jobs::Jobs};

pub(super) fn scratch() -> tempfile::TempDir {
    let parent = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/tmp/loader-modify-tests");
    std::fs::create_dir_all(&parent).unwrap();
    tempfile::Builder::new()
        .prefix("case-")
        .tempdir_in(parent)
        .unwrap()
}
fn fixture(root: &Path) -> (Installer, InstallRequest) {
    let settings = Arc::new(ConfigStore::open(&root.join("config")).unwrap());
    settings
        .update(|settings| settings.isolation = true)
        .unwrap();
    let request = InstallRequest {
        root: root.join("game"),
        name: "test".into(),
        minecraft: "1.20.1".into(),
        loader: None,
        optifine: None,
        fabric_api: None,
    };
    let instance = request.root.join("versions/test");
    atomic_write(&instance.join("test.json"), &serde_json::to_vec(&json!({"id":"test","clientVersion":"1.20.1","mainClass":"net.minecraft.client.main.Main","libraries":[]})).unwrap()).unwrap();
    atomic_write(&instance.join("test.jar"), b"client").unwrap();
    let installer = Installer {
        settings,
        downloads: DownloadManager::open(&root.join("downloads"), 2).unwrap(),
        jobs: Arc::new(Jobs::default()),
        client: reqwest::Client::new(),
    };
    (installer, request)
}

#[test]
fn legacy_and_changed_runtime_can_be_rebuilt_and_survive_rename() {
    let scratch = scratch();
    let (installer, request) = fixture(scratch.path());
    assert!(info(&installer, &request.root, "test").unwrap().can_modify);
    installed(&request, true).unwrap();
    assert!(info(&installer, &request.root, "test").unwrap().can_modify);
    versions::rename(&request.root, "test", "renamed").unwrap();
    assert!(
        info(&installer, &request.root, "renamed")
            .unwrap()
            .can_modify
    );
    atomic_write(
        &request.root.join("versions/renamed/renamed.jar"),
        b"custom client",
    )
    .unwrap();
    let external = info(&installer, &request.root, "renamed").unwrap();
    assert!(external.can_modify);
    assert!(external
        .warnings
        .iter()
        .any(|warning| warning.contains("备份原文件")));
    versions::rename(&request.root, "renamed", "still-external").unwrap();
    assert!(
        info(&installer, &request.root, "still-external")
            .unwrap()
            .can_modify
    );
}

#[test]
fn changed_profile_or_isolation_invalidates_preview() {
    let scratch = scratch();
    let (installer, install) = fixture(scratch.path());
    installed(&install, true).unwrap();
    let initial = info(&installer, &install.root, "test").unwrap();
    let request = ModifyRequest {
        id: "test".into(),
        root: install.root,
        loader: None,
        new_name: None,
        expected: initial.fingerprint,
    };
    assert!(validate_request(&installer, &request).is_ok());
    installer
        .settings
        .update(|settings| settings.isolation = false)
        .unwrap();
    assert!(validate_request(&installer, &request)
        .unwrap_err()
        .to_string()
        .contains("发生变化"));
}

#[test]
fn standard_loader_profiles_allow_in_place_without_or_with_broken_records() {
    for (kind, main, library) in [
        ("Vanilla", "net.minecraft.client.main.Main", None),
        (
            "Fabric",
            "net.fabricmc.loader.impl.launch.knot.KnotClient",
            Some("net.fabricmc:fabric-loader:0.16.9"),
        ),
        (
            "Quilt",
            "org.quiltmc.loader.impl.launch.knot.KnotClient",
            Some("org.quiltmc:quilt-loader:0.30.0"),
        ),
        (
            "Forge",
            "cpw.mods.bootstraplauncher.BootstrapLauncher",
            Some("net.minecraftforge:forge:1.20.1-47.2.18"),
        ),
        (
            "NeoForge",
            "cpw.mods.bootstraplauncher.BootstrapLauncher",
            Some("net.neoforged:neoforge:21.1.1"),
        ),
    ] {
        let scratch = scratch();
        let (installer, install) = fixture(scratch.path());
        let instance = install.root.join("versions/test");
        let profile = json!({"id":"test","clientVersion":"1.20.1","mainClass":main,
            "libraries":library.map(|name| vec![json!({"name":name})]).unwrap_or_default()});
        atomic_write(
            &instance.join("test.json"),
            &serde_json::to_vec(&profile).unwrap(),
        )
        .unwrap();
        for broken_record in [false, true] {
            if broken_record {
                atomic_write(&instance.join(record::RECORD), b"invalid old record").unwrap();
            }
            let info = info(&installer, &install.root, "test").unwrap();
            assert!(info.can_modify, "{kind}: {}", info.reason);
            assert_eq!(
                info.current
                    .as_ref()
                    .map_or("Vanilla", |loader| &loader.kind),
                kind
            );
            let request = ModifyRequest {
                id: "test".into(),
                root: install.root.clone(),
                loader: None,
                new_name: None,
                expected: info.fingerprint,
            };
            assert!(validate_request(&installer, &request).is_ok(), "{kind}");
        }
    }
}

#[test]
fn legacy_jar_changes_invalidate_preview_without_creating_a_record() {
    let scratch = scratch();
    let (installer, install) = fixture(scratch.path());
    let initial = info(&installer, &install.root, "test").unwrap();
    let request = ModifyRequest {
        id: "test".into(),
        root: install.root.clone(),
        loader: None,
        new_name: None,
        expected: initial.fingerprint,
    };
    assert!(validate_request(&installer, &request).is_ok());
    let instance = install.root.join("versions/test");
    atomic_write(&instance.join("test.jar"), b"another client").unwrap();
    assert!(validate_request(&installer, &request)
        .unwrap_err()
        .to_string()
        .contains("发生变化"));
    assert!(!instance.join(record::RECORD).exists());
}

#[test]
fn legacy_commit_and_restore_preserve_original_files_and_absent_ownership() {
    // Exercise the production preparation and transaction together, for both
    // a self-contained version and one inheriting its client from another version.
    for inherited in [false, true] {
        let scratch = scratch();
        let (installer, install) = fixture(scratch.path());
        let instance = install.root.join("versions/test");
        let base_profile = std::fs::read(instance.join("test.json")).unwrap();
        if inherited {
            atomic_write(&install.root.join("versions/base/base.json"), &base_profile).unwrap();
            atomic_write(
                &install.root.join("versions/base/base.jar"),
                b"parent client",
            )
            .unwrap();
            atomic_write(
                &instance.join("test.json"),
                br#"{"id":"test","inheritsFrom":"base"}"#,
            )
            .unwrap();
            std::fs::remove_file(instance.join("test.jar")).unwrap();
        }
        let original = std::fs::read(instance.join("test.json")).unwrap();
        atomic_write(&instance.join("mods/user.jar"), b"user mod").unwrap();
        atomic_write(&instance.join("saves/world/level.dat"), b"world").unwrap();
        let initial = info(&installer, &install.root, "test").unwrap();
        assert!(initial.can_modify);
        let stage_root = scratch.path().join("stage");
        let source = stage_root.join("versions/test");
        atomic_write(&source.join("test.json"), br#"{"id":"test","clientVersion":"1.20.1","mainClass":"net.fabricmc.loader.impl.launch.knot.KnotClient","libraries":[{"name":"net.fabricmc:fabric-loader:0.16.9"}]}"#).unwrap();
        atomic_write(&source.join("test.jar"), b"new client").unwrap();
        let mut target = install.clone();
        target.root = stage_root;
        target.loader = Some(LoaderChoice {
            kind: "Fabric".into(),
            version: "0.16.9".into(),
            metadata: Value::Null,
        });
        installed(&target, true).unwrap();
        let expected = prepare_in_place(
            &install.root,
            "test",
            &source,
            initial.current,
            &CancellationToken::new(),
        )
        .unwrap();
        assert!(!instance.join(record::RECORD).exists());
        assert!(!expected.contains_key("mods/user.jar"));
        let backup = transaction::commit(
            &install.root,
            "test",
            &source,
            &expected,
            &CancellationToken::new(),
        )
        .unwrap();
        let changed = info(&installer, &install.root, "test").unwrap();
        assert!(changed.can_modify);
        assert_eq!(changed.current.unwrap().kind, "Fabric");
        assert!(instance.join(record::RECORD).is_file());
        transaction::restore(
            &install.root,
            "test",
            backup.file_name().unwrap().to_str().unwrap(),
        )
        .unwrap();
        assert_eq!(std::fs::read(instance.join("test.json")).unwrap(), original);
        assert!(!instance.join(record::RECORD).exists());
        assert!(!instance.join(OVERRIDE).exists());
        if inherited {
            assert!(!instance.join("test.jar").exists());
            assert_eq!(
                std::fs::read(install.root.join("versions/base/base.jar")).unwrap(),
                b"parent client"
            );
            assert_eq!(
                std::fs::read(install.root.join("versions/base/base.json")).unwrap(),
                base_profile
            );
        } else {
            assert_eq!(std::fs::read(instance.join("test.jar")).unwrap(), b"client");
        }
        assert_eq!(
            std::fs::read(instance.join("mods/user.jar")).unwrap(),
            b"user mod"
        );
        assert_eq!(
            std::fs::read(instance.join("saves/world/level.dat")).unwrap(),
            b"world"
        );
        assert!(info(&installer, &install.root, "test").unwrap().can_modify);
    }
}

#[test]
fn unrecognized_custom_instances_require_copy_and_names_are_checked() {
    let scratch = scratch();
    let (installer, install) = fixture(scratch.path());
    let path = install.root.join("versions/test/test.json");
    let mut profile = versions::resolve(&install.root, "test").unwrap();
    profile["mainClass"] = json!("custom.EntryPoint");
    atomic_write(&path, &serde_json::to_vec(&profile).unwrap()).unwrap();
    let initial = info(&installer, &install.root, "test").unwrap();
    let mut request = ModifyRequest {
        id: "test".into(),
        root: install.root,
        loader: None,
        new_name: None,
        expected: initial.fingerprint,
    };
    assert!(validate_request(&installer, &request).is_err());
    request.new_name = Some("new".into());
    assert!(validate_request(&installer, &request).is_ok());
    request.new_name = Some("../escape".into());
    assert!(validate_request(&installer, &request).is_err());
    request.new_name = Some("test".into());
    assert!(validate_request(&installer, &request).is_err());
}

#[test]
fn new_instance_lock_reserves_name_without_creating_target_directory() {
    let scratch = scratch();
    let root = scratch.path();
    let guard = new_instance_guard(root, "copy").unwrap();
    assert!(!root.join("versions/copy").exists());
    assert!(new_instance_guard(root, "copy").is_err());
    drop(guard);
    std::fs::create_dir_all(root.join("versions/copy")).unwrap();
    assert!(new_instance_guard(root, "copy").is_err());
}

#[test]
fn managed_addons_remove_only_unmodified_owned_files_and_keep_shared_files() {
    let scratch = scratch();
    let root = scratch.path();
    let instance = root.join("instance");
    let stage = root.join("stage");
    atomic_write(&instance.join("mods/api.jar"), b"api").unwrap();
    atomic_write(&root.join("mods/shared.jar"), b"shared").unwrap();
    let old = record::ComponentRecord {
        schema: 1,
        instance_id: "test".into(),
        minecraft: "1.20.1".into(),
        loader: Some(LoaderChoice {
            kind: "Fabric".into(),
            version: "0.16.9".into(),
            metadata: Value::Null,
        }),
        files: vec![
            record::ManagedFile {
                path: "mods/api.jar".into(),
                sha256: record::hash(&instance.join("mods/api.jar"))
                    .unwrap()
                    .unwrap(),
                component: "FabricAPI".into(),
                shared: false,
            },
            record::ManagedFile {
                path: "mods/shared.jar".into(),
                sha256: record::hash(&root.join("mods/shared.jar"))
                    .unwrap()
                    .unwrap(),
                component: "FabricAPI".into(),
                shared: true,
            },
        ],
    };
    let mut next = old.clone();
    next.files.clear();
    next.loader = None;
    atomic_write(&stage.join("mods/api.jar"), b"api").unwrap();
    retain_addons(
        root,
        &instance,
        &stage,
        &old,
        &mut next,
        true,
        &CancellationToken::new(),
    )
    .unwrap();
    assert!(!stage.join("mods/api.jar").exists());
    assert!(root.join("mods/shared.jar").exists());
    atomic_write(&instance.join("mods/api.jar"), b"user edit").unwrap();
    atomic_write(&stage.join("mods/api.jar"), b"user edit").unwrap();
    retain_addons(
        root,
        &instance,
        &stage,
        &old,
        &mut next,
        true,
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(
        std::fs::read(stage.join("mods/api.jar")).unwrap(),
        b"user edit"
    );
}

#[test]
fn copying_shared_data_skips_caches_and_preserves_worlds_configuration_and_icons() {
    let scratch = scratch();
    let game = scratch.path().join("game");
    let instance = game.join("versions/test");
    let stage = scratch.path().join("stage");
    for path in [
        "saves/world/level.dat",
        "mods/user.jar",
        "config/user.toml",
        "options.txt",
        "libraries/ignored.jar",
        "assets/ignored",
        "logs/ignored",
        "versions/test/test.json",
        "versions/test/icon.png",
        "versions/test/.tmcl/favorite",
    ] {
        atomic_write(&game.join(path), path.as_bytes()).unwrap();
    }
    copy_instance_data(&instance, &game, &stage, "test", &CancellationToken::new()).unwrap();
    for path in [
        "saves/world/level.dat",
        "mods/user.jar",
        "config/user.toml",
        "options.txt",
        "icon.png",
        ".tmcl/favorite",
    ] {
        assert!(stage.join(path).is_file(), "{path}");
    }
    for path in ["libraries", "assets", "logs", "versions", "test.json"] {
        assert!(!stage.join(path).exists(), "{path}");
    }
}

#[test]
fn rename_does_not_bless_a_modified_profile() {
    let scratch = scratch();
    let (installer, request) = fixture(scratch.path());
    installed(&request, true).unwrap();
    let instance = request.root.join("versions/test");
    let mut profile = versions::resolve(&request.root, "test").unwrap();
    profile["mainClass"] = json!("custom.EntryPoint");
    atomic_write(
        &instance.join("test.json"),
        &serde_json::to_vec(&profile).unwrap(),
    )
    .unwrap();
    versions::rename(&request.root, "test", "renamed").unwrap();
    assert!(
        !info(&installer, &request.root, "renamed")
            .unwrap()
            .can_modify
    );
}

#[tokio::test]
async fn target_mod_preflight_reports_loader_mismatch_without_changing_files() {
    use std::io::Write;
    let scratch = scratch();
    let game = scratch.path().join("game");
    std::fs::create_dir_all(game.join("mods")).unwrap();
    let path = game.join("mods/fabric-only.jar");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
    zip.start_file("fabric.mod.json", zip::write::SimpleFileOptions::default())
        .unwrap();
    zip.write_all(br#"{"id":"fabric-only","version":"1.0"}"#)
        .unwrap();
    zip.finish().unwrap();
    let before = std::fs::read(&path).unwrap();
    let loader = Some(LoaderChoice {
        kind: "Forge".into(),
        version: "47.2.18".into(),
        metadata: Value::Null,
    });
    assert!(
        mod_check::check(game.clone(), check_profile("1.20.1", &loader), true)
            .await
            .unwrap_err()
            .to_string()
            .contains("fabric-only.jar")
    );
    assert_eq!(std::fs::read(path).unwrap(), before);
}

#[tokio::test]
async fn running_instance_and_mod_edits_exclude_loader_changes() {
    let scratch = scratch();
    let (installer, request) = fixture(scratch.path());
    installed(&request, true).unwrap();
    let instance = request.root.join("versions/test");
    let guard = crate::resources::install::launch_guard(&instance).unwrap();
    assert!(update::operation_guard(&request.root, "test").is_err());
    drop(guard);
    let launch_path = safe_join(&request.root, ".tmcl/locks/launch-test.lock").unwrap();
    std::fs::create_dir_all(launch_path.parent().unwrap()).unwrap();
    let launch = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(launch_path)
        .unwrap();
    launch.try_lock_shared().unwrap();
    assert!(update::operation_guard(&request.root, "test").is_err());
    drop(launch);
    assert!(update::operation_guard(&request.root, "test").is_ok());
    drop(installer);
}
