use super::super::tests::scratch;
use super::*;

fn setup(root: &Path) -> (PathBuf, BTreeMap<String, Option<String>>) {
    let instance = root.join("versions/test");
    atomic_write(&instance.join("test.json"), b"old profile").unwrap();
    atomic_write(&instance.join("test.jar"), b"old client").unwrap();
    atomic_write(&instance.join("saves/world/level.dat"), b"world").unwrap();
    let stage = root.join("stage");
    atomic_write(&stage.join("test.json"), b"new profile").unwrap();
    atomic_write(&stage.join("test.jar"), b"new client").unwrap();
    let expected = ["test.json", "test.jar"]
        .into_iter()
        .map(|path| (path.into(), record::hash(&instance.join(path)).unwrap()))
        .collect();
    (stage, expected)
}
#[test]
fn commit_restore_and_world_preservation() {
    let scratch = scratch();
    let root = scratch.path();
    let (stage, expected) = setup(root);
    let backup = commit(root, "test", &stage, &expected, &CancellationToken::new()).unwrap();
    assert_eq!(
        fs::read(root.join("versions/test/test.json")).unwrap(),
        b"new profile"
    );
    restore(root, "test", backup.file_name().unwrap().to_str().unwrap()).unwrap();
    assert_eq!(
        fs::read(root.join("versions/test/test.jar")).unwrap(),
        b"old client"
    );
    assert_eq!(
        fs::read(root.join("versions/test/saves/world/level.dat")).unwrap(),
        b"world"
    );
    assert_eq!(history(root, "test").unwrap()[0].state, "restored");
}
#[test]
fn cancelled_and_stale_commits_leave_originals() {
    let scratch = scratch();
    let root = scratch.path();
    let (stage, expected) = setup(root);
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(commit(root, "test", &stage, &expected, &cancel).is_err());
    atomic_write(&root.join("versions/test/test.json"), b"user edit").unwrap();
    assert!(commit(root, "test", &stage, &expected, &CancellationToken::new()).is_err());
    assert_eq!(
        fs::read(root.join("versions/test/test.jar")).unwrap(),
        b"old client"
    );
    assert!(history(root, "test").unwrap().is_empty());
}
#[test]
fn restore_preflights_all_files_and_rejects_modified_content_or_corrupt_backups() {
    let scratch = scratch();
    let root = scratch.path();
    let (stage, expected) = setup(root);
    let backup = commit(root, "test", &stage, &expected, &CancellationToken::new()).unwrap();
    let id = backup.file_name().unwrap().to_str().unwrap();
    atomic_write(&root.join("versions/test/test.json"), b"user edit").unwrap();
    assert!(restore(root, "test", id).is_err());
    assert_eq!(
        fs::read(root.join("versions/test/test.jar")).unwrap(),
        b"new client"
    );
    atomic_write(&root.join("versions/test/test.json"), b"new profile").unwrap();
    atomic_write(&backup.join("files/test.jar"), b"corrupt backup").unwrap();
    assert!(restore(root, "test", id).is_err());
    assert_eq!(
        fs::read(root.join("versions/test/test.json")).unwrap(),
        b"new profile"
    );
}
#[test]
fn interrupted_commit_blocks_launch_until_recovered_and_rejects_path_escape() {
    let scratch = scratch();
    let root = scratch.path();
    let (stage, expected) = setup(root);
    let backup = commit(root, "test", &stage, &expected, &CancellationToken::new()).unwrap();
    let mut log = journal(&backup).unwrap();
    log.state = "applying".into();
    save(&backup, &log).unwrap();
    assert!(ensure_ready(root, "test").is_err());
    assert!(update::ensure_ready(root, "test").is_err());
    restore(root, "test", backup.file_name().unwrap().to_str().unwrap()).unwrap();
    assert!(ensure_ready(root, "test").is_ok());
    for path in [
        "../outside",
        "saves/world/level.dat",
        ".tmcl/settings.json",
        "mods/../outside.jar",
    ] {
        assert!(validate_path("test", path).is_err());
    }
}

#[cfg(windows)]
#[test]
fn failed_second_replacement_rolls_back_first_and_retains_recovery_record() {
    use std::os::windows::fs::OpenOptionsExt;
    let scratch = scratch();
    let root = scratch.path();
    let (stage, expected) = setup(root);
    // The JAR sorts before the JSON. Lock the JSON against replacement after the
    // backup can be read, forcing a failure after the first file was committed.
    let locked = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(root.join("versions/test/test.json"))
        .unwrap();
    assert!(commit(root, "test", &stage, &expected, &CancellationToken::new()).is_err());
    assert_eq!(
        fs::read(root.join("versions/test/test.jar")).unwrap(),
        b"old client"
    );
    assert_eq!(
        fs::read(root.join("versions/test/test.json")).unwrap(),
        b"old profile"
    );
    drop(locked);
    assert_eq!(history(root, "test").unwrap()[0].state, "rolled_back");
    assert!(ensure_ready(root, "test").is_ok());
}

#[cfg(windows)]
#[test]
fn interrupted_manual_restore_blocks_launch_and_can_resume() {
    use std::os::windows::fs::OpenOptionsExt;
    let scratch = scratch();
    let root = scratch.path();
    let (stage, expected) = setup(root);
    let backup = commit(root, "test", &stage, &expected, &CancellationToken::new()).unwrap();
    let id = backup.file_name().unwrap().to_str().unwrap();
    // Recovery reverses the commit order: restore the JSON, then fail on the JAR.
    let locked = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(root.join("versions/test/test.jar"))
        .unwrap();
    assert!(restore(root, "test", id).is_err());
    assert_eq!(
        fs::read(root.join("versions/test/test.json")).unwrap(),
        b"old profile"
    );
    assert_eq!(
        fs::read(root.join("versions/test/test.jar")).unwrap(),
        b"new client"
    );
    assert_eq!(history(root, "test").unwrap()[0].state, "recovery_failed");
    assert!(update::ensure_ready(root, "test").is_err());
    drop(locked);
    restore(root, "test", id).unwrap();
    assert_eq!(
        fs::read(root.join("versions/test/test.jar")).unwrap(),
        b"old client"
    );
    assert!(update::ensure_ready(root, "test").is_ok());
}
