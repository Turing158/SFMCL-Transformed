use super::*;
use crate::{
    config::{ConfigStore, GameDirectory},
    resources::datapacks::WorldSelection,
};
use std::io::Write;

struct Fixture {
    temp: tempfile::TempDir,
    settings: Settings,
    jobs: Jobs,
    directory: PathBuf,
    root: PathBuf,
}
impl Fixture {
    fn new(isolation: bool) -> Self {
        let scratch =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/tmp/world-backup-tests");
        fs::create_dir_all(&scratch).unwrap();
        let temp = tempfile::tempdir_in(scratch).unwrap();
        let directory = temp.path().join("game");
        let root = directory.join(".minecraft");
        let store = ConfigStore::open(&temp.path().join("settings")).unwrap();
        store
            .update(|settings| {
                settings.active_dir = directory.to_string_lossy().into_owned();
                settings.game_dirs = vec![GameDirectory {
                    name: "test".into(),
                    path: settings.active_dir.clone(),
                    direct_root: false,
                }];
                settings.isolation = isolation;
            })
            .unwrap();
        for id in ["one", "two"] {
            let file = root.join(format!("versions/{id}/{id}.json"));
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, br#"{"id":"1.21.4","libraries":[]}"#).unwrap();
            let game = if isolation {
                root.join(format!("versions/{id}"))
            } else {
                root.clone()
            };
            let world = game.join("saves/世界 A");
            fs::create_dir_all(world.join("region/empty")).unwrap();
            fs::write(
                world.join("level.dat"),
                fastnbt::to_bytes(&serde_json::json!({"Data":{"LevelName":"世界 A"}})).unwrap(),
            )
            .unwrap();
            fs::write(world.join("region/r.0.0.mca"), b"original chunks").unwrap();
        }
        Self {
            temp,
            settings: store.get(),
            jobs: Jobs::default(),
            directory,
            root,
        }
    }
    fn target(&self, id: &str) -> Target {
        Target::resolve(
            &self.settings,
            WorldSelection {
                directory: self.directory.clone(),
                version_id: id.into(),
                world_id: "世界 A".into(),
            },
        )
        .unwrap()
    }
}

#[test]
fn backup_restore_and_delete_preserve_world_bytes_and_resolve_isolation() {
    for isolated in [true, false] {
        let fixture = Fixture::new(isolated);
        let one = fixture.target("one");
        let two = fixture.target("two");
        let backup = create(&one, &fixture.settings, &fixture.jobs).unwrap();
        let name = backup.file_name().unwrap().to_str().unwrap();
        assert_eq!(list(&two).unwrap().len(), if isolated { 0 } else { 1 });
        let mut zip = zip::ZipArchive::new(File::open(&backup).unwrap()).unwrap();
        assert!(zip.by_name("session.lock").is_err());
        assert!(zip.by_name("region/empty/").is_ok());
        drop(zip);
        fs::write(one.world.join("region/r.0.0.mca"), b"current chunks").unwrap();
        let restored = restore(&one, &fixture.settings, &fixture.jobs, name).unwrap();
        assert_eq!(
            fs::read(restored.join("region/r.0.0.mca")).unwrap(),
            b"original chunks"
        );
        assert_eq!(
            fs::read(restored.join("level.dat")).unwrap(),
            fs::read(one.world.join("level.dat")).unwrap()
        );
        assert_eq!(
            fs::read(one.world.join("region/r.0.0.mca")).unwrap(),
            b"current chunks"
        );
        assert!(restored.join("region/empty").is_dir());
        assert!(!restored.join("session.lock").exists());
        assert_eq!(restored.parent(), one.world.parent());
        delete(&one, &fixture.settings, &fixture.jobs, name).unwrap();
        assert!(list(&one).unwrap().is_empty());
        assert!(restored.join("level.dat").exists());
        assert!(one.world.join("level.dat").exists());
    }
}

#[test]
fn active_world_and_replaced_world_refuse_backup_without_partial_archives() {
    let fixture = Fixture::new(true);
    let target = fixture.target("one");
    let lock = lock_world(&target.world).unwrap();
    assert!(create(&target, &fixture.settings, &fixture.jobs).is_err());
    assert!(list(&target).unwrap().is_empty());
    drop(lock);
    let backup = create(&target, &fixture.settings, &fixture.jobs).unwrap();
    let name = backup.file_name().unwrap().to_str().unwrap();
    let lock = lock_world(&target.world).unwrap();
    assert!(restore(&target, &fixture.settings, &fixture.jobs, name).is_err());
    drop(lock);
    fs::rename(&target.world, target.world.with_file_name("old-world")).unwrap();
    fs::create_dir_all(&target.world).unwrap();
    fs::write(target.world.join("level.dat"), b"replacement").unwrap();
    assert!(create(&target, &fixture.settings, &fixture.jobs).is_err());
    assert!(restore(&target, &fixture.settings, &fixture.jobs, name).is_err());
    assert_eq!(list(&target).unwrap().len(), 1);
}

#[test]
fn invalid_backups_never_publish_a_world_or_escape_the_game() {
    let fixture = Fixture::new(true);
    let target = fixture.target("one");
    let folder = folder(&target).unwrap();
    fs::create_dir_all(&folder).unwrap();
    for (name, entry) in [
        ("escape.zip", "../../escape"),
        ("invalid.zip", "level.dat"),
        ("missing.zip", "region/chunks"),
    ] {
        let mut zip = zip::ZipWriter::new(File::create(folder.join(name)).unwrap());
        zip.start_file(entry, SimpleFileOptions::default()).unwrap();
        zip.write_all(b"invalid").unwrap();
        zip.finish().unwrap();
        assert!(restore(&target, &fixture.settings, &fixture.jobs, name).is_err());
    }
    for name in ["../escape.zip", "C:\\escape.zip", "invalid.txt"] {
        assert!(restore(&target, &fixture.settings, &fixture.jobs, name).is_err());
        assert!(delete(&target, &fixture.settings, &fixture.jobs, name).is_err());
    }
    assert_eq!(
        fs::read_dir(target.world.parent().unwrap())
            .unwrap()
            .count(),
        1
    );
    assert_eq!(fs::read_dir(folder).unwrap().count(), 3);
    assert!(!fixture.temp.path().join("escape").exists());
    assert!(!fixture.root.join("escape").exists());
}
