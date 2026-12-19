//! Opt-in network smoke test in an explicitly supplied disposable directory.
use anyhow::{bail, Context, Result};
use sfmcl_t_core::{
    config::ConfigStore,
    downloads::{DownloadManager, Status},
    jobs::Jobs,
    minecraft::{
        installer::{InstallRequest, Installer},
        loader_modify::{self, ModifyRequest},
        loaders, versions,
    },
    paths::atomic_write,
};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

async fn wait(installer: &Installer, id: String) -> Result<()> {
    for _ in 0..1200 {
        let job = installer
            .jobs
            .snapshots()
            .into_iter()
            .find(|job| job.id == id)
            .context("job missing")?;
        if job.status.terminal() {
            for line in job.log {
                println!("{line}");
            }
            if job.status != Status::Completed {
                bail!("{}: {:?}", job.title, job.error);
            }
            println!("PASS: {}", job.title);
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    installer.jobs.cancel(&id)?;
    bail!("smoke timeout")
}

#[tokio::main]
async fn main() -> Result<()> {
    let directory = PathBuf::from(
        std::env::args()
            .nth(1)
            .context("absolute disposable directory required")?,
    );
    let resume = std::env::args().any(|arg| arg == "--resume");
    if !directory.is_absolute() || directory.exists() && !resume {
        bail!(
            "supply an absolute directory that does not exist, or --resume for this smoke fixture"
        );
    }
    std::fs::create_dir_all(&directory)?;
    let root = directory.join("game");
    let old_work: Vec<_> = std::fs::read_dir(root.join(".tmcl/loader-work"))
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .collect();
    let settings = Arc::new(ConfigStore::open(&directory.join("config"))?);
    settings.update(|settings| settings.isolation = true)?;
    let installer = Arc::new(Installer {
        settings,
        downloads: DownloadManager::open(&directory.join("downloads"), 12)?,
        jobs: Arc::new(Jobs::default()),
        client: sfmcl_t_core::http_client()?,
    });
    if resume {
        for batch in installer
            .downloads
            .snapshots()
            .await
            .into_iter()
            .filter(|batch| batch.root.starts_with(root.join(".tmcl/loader-work")))
        {
            if !batch.status.terminal() {
                installer.downloads.cancel(&batch.id).await?;
            }
            installer.downloads.clear(&batch.id).await?;
        }
    }
    if !resume {
        let id = installer
            .start(InstallRequest {
                minecraft: "1.20.1".into(),
                name: "managed".into(),
                root: root.clone(),
                loader: None,
                optifine: None,
                fabric_api: None,
            })
            .await?;
        wait(&installer, id).await?;
    }
    let instance = root.join("versions/managed");
    atomic_write(&instance.join("saves/sentinel.txt"), b"keep world")?;
    atomic_write(&instance.join("config/sentinel.toml"), b"keep config")?;
    atomic_write(&instance.join("mods/sentinel.txt"), b"keep user files")?;
    let original_json = std::fs::read(instance.join("managed.json"))?;
    for kind in ["Fabric", "Quilt", "Forge", "NeoForge"] {
        let loader =
            loaders::catalog_with_sources(&installer.client, &installer.sources(), "1.20.1", kind)
                .await?
                .into_iter()
                .next()
                .context("empty loader catalog")?;
        let info = loader_modify::info(&installer, &root, "managed")?;
        if !info.can_modify {
            bail!("managed instance became external: {}", info.reason);
        }
        let request = ModifyRequest {
            id: "managed".into(),
            root: root.clone(),
            loader: Some(loader),
            new_name: None,
            expected: info.fingerprint,
        };
        let preview = loader_modify::preview(&installer, &request).await?;
        println!(
            "Preview: {} -> {kind}: {:?}",
            versions::loader(&versions::resolve(&root, "managed")?),
            preview.warnings
        );
        wait(&installer, installer.modify_loader(request).await?).await?;
        if versions::loader(&versions::resolve(&root, "managed")?) != kind {
            bail!("loader mismatch");
        }
        for (file, bytes) in [
            ("saves/sentinel.txt", &b"keep world"[..]),
            ("config/sentinel.toml", &b"keep config"[..]),
            ("mods/sentinel.txt", &b"keep user files"[..]),
        ] {
            if std::fs::read(instance.join(file))? != bytes {
                bail!("personal file changed: {file}");
            }
        }
    }
    let info = loader_modify::info(&installer, &root, "managed")?;
    wait(
        &installer,
        installer
            .modify_loader(ModifyRequest {
                id: "managed".into(),
                root: root.clone(),
                loader: None,
                new_name: None,
                expected: info.fingerprint,
            })
            .await?,
    )
    .await?;
    if versions::loader(&versions::resolve(&root, "managed")?) != "Vanilla" {
        bail!("remove failed");
    }
    let info = loader_modify::info(&installer, &root, "managed")?;
    let backup = &info.backups.first().context("missing backup")?.id;
    loader_modify::restore(&root, "managed", backup)?;
    if versions::loader(&versions::resolve(&root, "managed")?) != "NeoForge" {
        bail!("restore failed");
    }
    let before_copy = std::fs::read(instance.join("managed.json"))?;
    let copy_name = format!("copy-{}", uuid::Uuid::new_v4());
    let info = loader_modify::info(&installer, &root, "managed")?;
    wait(
        &installer,
        installer
            .modify_loader(ModifyRequest {
                id: "managed".into(),
                root: root.clone(),
                loader: None,
                new_name: Some(copy_name.clone()),
                expected: info.fingerprint,
            })
            .await?,
    )
    .await?;
    if std::fs::read(instance.join("managed.json"))? != before_copy {
        bail!("copy changed original");
    }
    if std::fs::read(
        root.join("versions")
            .join(&copy_name)
            .join("saves/sentinel.txt"),
    )? != b"keep world"
    {
        bail!("copy lost world");
    }
    let after_copy = loader_modify::info(&installer, &root, &copy_name)?;
    if !after_copy.can_modify {
        bail!("copy ownership invalid");
    }
    if !resume && std::fs::read(instance.join("managed.json"))? == original_json {
        bail!("expected restored NeoForge");
    }
    if installer
        .downloads
        .snapshots()
        .await
        .iter()
        .any(|batch| batch.root.starts_with(root.join(".tmcl/loader-work")))
    {
        bail!("staging download records leaked");
    }
    if std::fs::read_dir(root.join(".tmcl/loader-work"))?
        .filter_map(|entry| entry.ok())
        .any(|entry| !old_work.contains(&entry.path()))
    {
        bail!("staging directory leaked");
    }
    atomic_write(
        &directory.join("verification.json"),
        &serde_json::to_vec_pretty(
            &serde_json::json!({"status":"passed","minecraft":"1.20.1","loaders":["Fabric","Quilt","Forge","NeoForge"],"removal":true,"restore":true,"separateCopy":true,"preservedData":true,"stagingClean":true}),
        )?,
    )?;
    println!(
        "PASS: all loader modification scenarios in {}",
        Path::new(&directory).display()
    );
    Ok(())
}
