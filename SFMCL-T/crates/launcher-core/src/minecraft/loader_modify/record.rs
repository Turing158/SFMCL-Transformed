use super::*;
use sha2::{Digest, Sha256};
use std::io::Read;

pub const RECORD: &str = ".tmcl/loader-components.json";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedFile {
    pub path: String,
    pub sha256: String,
    pub component: String,
    #[serde(default)]
    pub shared: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentRecord {
    pub schema: u32,
    pub instance_id: String,
    pub minecraft: String,
    pub loader: Option<LoaderChoice>,
    pub files: Vec<ManagedFile>,
}

pub(super) fn hash(path: &Path) -> Result<Option<String>> {
    if !path.try_exists()? {
        return Ok(None);
    }
    if !path.is_file() {
        bail!("文件路径被目录占用：{}", path.display());
    }
    let mut input = std::fs::File::open(path)?;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 128 * 1024];
    loop {
        let count = input.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok(Some(hex::encode(digest.finalize())))
}

pub(super) fn read(instance: &Path) -> Result<Option<ComponentRecord>> {
    let path = safe_join(instance, RECORD)?;
    if !path.exists() {
        return Ok(None);
    }
    let record: ComponentRecord = serde_json::from_slice(&std::fs::read(path)?)?;
    if record.schema != 1 {
        bail!("不支持此加载器组件记录版本");
    }
    valid_name(&record.instance_id)?;
    valid_name(&record.minecraft)?;
    let mut seen = std::collections::HashSet::new();
    for file in &record.files {
        validate_file(file)?;
        if !seen.insert((file.shared, file.path.to_lowercase())) {
            bail!("组件记录存在重复文件");
        }
    }
    Ok(Some(record))
}

pub(super) fn validate_file(file: &ManagedFile) -> Result<()> {
    let relative = archive::relative(&file.path)?;
    if relative != file.path
        || file.path.contains('\\')
        || file.sha256.len() != 64
        || !file.sha256.bytes().all(|c| c.is_ascii_hexdigit())
    {
        bail!("组件记录包含无效文件");
    }
    let runtime = !file.shared
        && !relative.contains('/')
        && (relative.ends_with(".json") || relative.ends_with(".jar"))
        && file.component == "runtime";
    let addon = relative.starts_with("mods/")
        && relative.ends_with(".jar")
        && ["FabricAPI", "OptiFine"].contains(&file.component.as_str());
    if !runtime && !addon {
        bail!("组件记录包含非组件文件：{}", file.path);
    }
    Ok(())
}

pub(super) fn save(instance: &Path, record: &ComponentRecord) -> Result<()> {
    atomic_write(
        &safe_join(instance, RECORD)?,
        &serde_json::to_vec_pretty(record)?,
    )
}

/// Snapshot only this instance's runtime, even for versions installed before
/// component records existed. Keep known addon ownership without claiming mods.
/// The snapshot stays in memory: a failed install must leave no adopted record.
pub(super) fn baseline(
    instance: &Path,
    id: &str,
    minecraft: &str,
    loader: Option<LoaderChoice>,
) -> Result<ComponentRecord> {
    let mut record = read(instance)
        .ok()
        .flatten()
        .unwrap_or_else(|| ComponentRecord {
            schema: 1,
            instance_id: uuid::Uuid::new_v4().to_string(),
            minecraft: minecraft.into(),
            loader: loader.clone(),
            files: vec![],
        });
    record.minecraft = minecraft.into();
    record.loader = loader;
    record.files.retain(|file| file.component != "runtime");
    for extension in ["json", "jar"] {
        let path = format!("{id}.{extension}");
        if let Some(sha256) = hash(&safe_join(instance, &path)?)? {
            record.files.push(ManagedFile {
                path,
                sha256,
                component: "runtime".into(),
                shared: false,
            });
        }
    }
    Ok(record)
}

pub(crate) fn installed(request: &InstallRequest, isolation: bool) -> Result<()> {
    let instance = safe_join(&request.root, format!("versions/{}", request.name))?;
    let mut files = vec![];
    for extension in ["json", "jar"] {
        let path = format!("{}.{extension}", request.name);
        files.push(ManagedFile {
            sha256: hash(&safe_join(&instance, &path)?)?.context("安装后的启动文件缺失")?,
            path,
            component: "runtime".into(),
            shared: false,
        });
    }
    let mut addon = |path: String, component: &str| -> Result<()> {
        let base = if isolation { &instance } else { &request.root };
        files.push(ManagedFile {
            sha256: hash(&safe_join(base, &path)?)?.context("安装后的组件文件缺失")?,
            path,
            component: component.into(),
            shared: !isolation,
        });
        Ok(())
    };
    if let Some(api) = &request.fabric_api {
        let file = Path::new(&api.path)
            .file_name()
            .context("Fabric API 文件名为空")?
            .to_string_lossy();
        addon(format!("mods/{file}"), "FabricAPI")?;
    }
    if let Some(optifine) = &request.optifine {
        addon(
            format!(
                "mods/OptiFine_{}_{}.jar",
                request.minecraft, optifine.version
            ),
            "OptiFine",
        )?;
    }
    save(
        &instance,
        &ComponentRecord {
            schema: 1,
            instance_id: uuid::Uuid::new_v4().to_string(),
            minecraft: request.minecraft.clone(),
            loader: request.loader.clone(),
            files,
        },
    )
}

/// Keep ownership valid after the existing rename operation rewrites the profile.
pub(crate) fn renamed(instance: &Path, old: &str, new: &str, original_json: &[u8]) -> Result<()> {
    // Renaming must not bless a profile whose component ownership was already stale.
    let Some(mut record) = read(instance)? else {
        return Ok(());
    };
    if !record.files.iter().any(|file| {
        file.component == "runtime"
            && file.path == format!("{old}.json")
            && file.sha256 == hex::encode(Sha256::digest(original_json))
    }) {
        return Ok(());
    }
    for file in record
        .files
        .iter()
        .filter(|file| file.component == "runtime" && file.path == format!("{old}.jar"))
    {
        if hash(&safe_join(instance, format!("{new}.jar"))?)?.as_ref() != Some(&file.sha256) {
            return Ok(());
        }
    }
    for file in &mut record.files {
        if file.component == "runtime" {
            for extension in ["json", "jar"] {
                if file.path == format!("{old}.{extension}") {
                    file.path = format!("{new}.{extension}");
                    file.sha256 = hash(&safe_join(instance, &file.path)?)?
                        .context("重命名后的启动文件缺失")?;
                }
            }
        }
    }
    save(instance, &record)
}
