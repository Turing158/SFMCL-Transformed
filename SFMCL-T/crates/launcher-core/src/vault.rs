use anyhow::{Context, Result};
#[cfg(any(not(windows), test))]
mod native;
#[cfg(not(windows))]
use native::AccountFile;
mod channels;
mod playtogether;
pub use channels::import_channel;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
};

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Tokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub littleskin: Option<LittleSkinTokens>,
    #[serde(default)]
    pub client_token: String,
    pub access: String,
    pub refresh: String,
    pub expires_at: u64,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct LittleSkinTokens {
    pub client_id: String,
    pub access: String,
    pub refresh: String,
    pub expires_at: u64,
}
#[derive(Clone, Default, Serialize, Deserialize)]
struct Secrets {
    tokens: HashMap<String, Tokens>,
    curseforge_key: String,
}
pub struct Vault {
    path: PathBuf,
    service_directory: PathBuf,
    accounts: Mutex<AccountFile>,
}

#[cfg(windows)]
#[derive(Default)]
struct AccountFile(Option<Secrets>);

#[cfg(windows)]
impl AccountFile {
    fn load(&mut self, path: &Path) -> Result<&Secrets> {
        if self.0.is_none() {
            let secrets = match std::fs::read(path) {
                Ok(bytes) => serde_json::from_slice(
                    &unprotect(&bytes).context("当前 Windows 用户无法解密账号凭据")?,
                )
                .map_err(|_| anyhow::anyhow!("账号凭据内容无效"))?,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Secrets::default(),
                Err(e) => return Err(e.into()),
            };
            self.0 = Some(secrets);
        }
        Ok(self.0.as_ref().expect("credentials loaded"))
    }
    fn read<T>(&mut self, path: &Path, query: impl FnOnce(&Secrets) -> T) -> Result<T> {
        Ok(query(self.load(path)?))
    }
    fn update(&mut self, path: &Path, change: impl FnOnce(&mut Secrets) -> bool) -> Result<()> {
        let mut next = self.load(path)?.clone();
        if change(&mut next) {
            crate::paths::atomic_write(path, &protect(&serde_json::to_vec(&next)?)?)?;
            self.0 = Some(next);
        }
        Ok(())
    }
}

impl Vault {
    pub fn open(dir: &Path) -> Result<Self> {
        let base = directories::BaseDirs::new().context("无法定位用户凭据目录")?;
        Self::open_with_service_directory(
            dir,
            base.data_local_dir().join("SFMCL-T/service-credentials"),
        )
    }
    pub(crate) fn open_with_service_directory(
        dir: &Path,
        service_directory: PathBuf,
    ) -> Result<Self> {
        let path = dir.join("credentials.dat");
        Ok(Self {
            path,
            service_directory,
            accounts: Mutex::default(),
        })
    }
    /// Older callers only distinguish available and absent credentials.
    pub fn get(&self, id: &str) -> Option<Tokens> {
        self.try_get(id).ok().flatten()
    }
    pub fn try_get(&self, id: &str) -> Result<Option<Tokens>> {
        self.read(|secrets| secrets.tokens.get(id).cloned())
    }
    fn read<T>(&self, query: impl FnOnce(&Secrets) -> T) -> Result<T> {
        self.accounts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .read(&self.path, query)
    }
    pub(crate) fn verify(&self) -> Result<()> {
        self.read(|_| ())
    }
    pub fn put(&self, id: &str, tokens: Tokens) -> Result<()> {
        self.update(|next| {
            next.tokens.insert(id.into(), tokens);
            true
        })
    }
    pub fn remove(&self, id: &str) -> Result<()> {
        self.update(|next| next.tokens.remove(id).is_some())
    }
    fn update(&self, change: impl FnOnce(&mut Secrets) -> bool) -> Result<()> {
        self.accounts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .update(&self.path, change)
    }
    pub(crate) fn curseforge_key(&self) -> Result<String> {
        let environment = crate::brand::environment("CURSEFORGE_API_KEY")
            .and_then(|value| value.into_string().ok());
        resolve_curseforge_key(
            environment.as_deref(),
            || {
                #[cfg(windows)]
                return self.read(|s| s.curseforge_key.clone());
                #[cfg(not(windows))]
                Ok(String::new())
            },
            || {
                let key = read_service_key(&self.service_directory.join("curseforge.dat"))?;
                #[cfg(windows)]
                if key.is_empty() {
                    let base = directories::BaseDirs::new().context("无法定位用户凭据目录")?;
                    return read_service_key(
                        &base
                            .data_local_dir()
                            .join("TMCL/service-credentials/curseforge.dat"),
                    );
                }
                Ok(key)
            },
            option_env!("SFMCL_T_BUNDLED_CURSEFORGE_API_KEY"),
        )
    }
    pub(crate) fn littleskin_client_id(&self) -> Result<String> {
        // Only the public OAuth client ID travels with the binary. A channel
        // explicitly imported on this machine still takes precedence.
        let local = read_service_key(&self.service_directory.join("littleskin.dat"))?;
        resolve_littleskin_client_id(&local, option_env!("SFMCL_T_LITTLESKIN_CLIENT_ID"))
    }
}

fn service_value<'a>(local: &'a str, bundled: Option<&'a str>) -> Option<&'a str> {
    [Some(local), bundled]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|value| !value.is_empty())
}

fn resolve_littleskin_client_id(local: &str, bundled: Option<&str>) -> Result<String> {
    let id = service_value(local, bundled)
        .context("此版本未配置 LittleSkin 浏览器登录，请在「第三方登录」中选择 LittleSkin")?;
    anyhow::ensure!(
        id.bytes().all(|b| b.is_ascii_graphic()),
        "LittleSkin 应用标识格式无效，请联系维护者"
    );
    Ok(id.to_owned())
}

fn resolve_curseforge_key(
    environment: Option<&str>,
    legacy: impl FnOnce() -> Result<String>,
    service_key: impl FnOnce() -> Result<String>,
    bundled: Option<&str>,
) -> Result<String> {
    if let Some(key) = environment.map(str::trim).filter(|key| !key.is_empty()) {
        return Ok(key.to_owned());
    }
    let legacy = legacy()?;
    if !legacy.trim().is_empty() {
        return Ok(legacy.trim().to_owned());
    }
    Ok(service_value(&service_key()?, bundled)
        .unwrap_or_default()
        .to_owned())
}

#[cfg(windows)]
fn read_service_key(path: &Path) -> Result<String> {
    let encrypted = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(error) => return Err(error.into()),
    };
    // Never attach the decrypted value to an error (FromUtf8Error owns its input).
    let plaintext = unprotect(&encrypted)?;
    let key = std::str::from_utf8(&plaintext).map_err(|_| anyhow::anyhow!("无法读取渠道凭据"))?;
    Ok(key.trim().to_owned())
}

#[cfg(not(windows))]
fn read_service_key(path: &Path) -> Result<String> {
    let channel = path
        .file_stem()
        .and_then(|s| s.to_str())
        .context("渠道名称无效")?;
    match native::entry(native::CHANNEL_SERVICE, channel)?.get_password() {
        Ok(value) => Ok(value.trim().to_owned()),
        Err(keyring::Error::NoEntry) => Ok(String::new()),
        Err(error) => Err(native::keyring_error(error)),
    }
}

pub(crate) fn playtogether_api_urls() -> Result<Vec<String>> {
    let base = directories::BaseDirs::new().context("无法定位用户凭据目录")?;
    read_playtogether_api_urls(
        &base
            .data_local_dir()
            .join("SFMCL-T/service-credentials/playtogether.dat"),
        option_env!("SFMCL_T_PLAYTOGETHER_CONFIG"),
    )
}

fn read_playtogether_api_urls(path: &Path, bundled: Option<&str>) -> Result<Vec<String>> {
    let local = read_service_key(path).context("无法读取SFMCL联机配置")?;
    let config =
        service_value(&local, bundled).context("此启动器尚未配置SFMCL联机，请联系维护者")?;
    playtogether::parse(config)?.api_urls()
}

#[cfg(windows)]
fn crypt(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    // DPAPI binds encrypted credentials to the current Windows user. The output
    // allocation belongs to Windows and must be released with LocalFree.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData as *mut _);
        Ok(result)
    }
}
#[cfg(windows)]
pub(crate) fn protect(bytes: &[u8]) -> Result<Vec<u8>> {
    crypt(bytes, true)
}
#[cfg(windows)]
fn unprotect(bytes: &[u8]) -> Result<Vec<u8>> {
    crypt(bytes, false)
}

#[cfg(test)]
#[test]
fn littleskin_prefers_imported_id_and_falls_back_to_the_bundled_public_id() {
    assert_eq!(
        resolve_littleskin_client_id("local", Some("bundled")).unwrap(),
        "local"
    );
    assert_eq!(
        resolve_littleskin_client_id("", Some(" bundled\r\n")).unwrap(),
        "bundled"
    );
    for missing in [None, Some("  ")] {
        assert!(resolve_littleskin_client_id("", missing)
            .unwrap_err()
            .to_string()
            .contains("第三方登录"));
    }
    let error = resolve_littleskin_client_id("", Some("bad\ninput")).unwrap_err();
    assert!(!error.to_string().contains("bad"));
}

#[cfg(test)]
#[test]
fn curseforge_uses_the_packaged_key_only_when_local_sources_are_empty() {
    let bundled = Some(" bundled ");
    let empty = || Ok(String::new());
    let unused = || panic!("unexpected credential lookup");
    assert_eq!(
        resolve_curseforge_key(Some(" override "), unused, unused, bundled).unwrap(),
        "override"
    );
    assert_eq!(
        resolve_curseforge_key(None, || Ok(" legacy ".into()), unused, bundled).unwrap(),
        "legacy"
    );
    assert_eq!(
        resolve_curseforge_key(Some("  "), empty, || Ok("service".into()), bundled).unwrap(),
        "service"
    );
    assert_eq!(
        resolve_curseforge_key(None, empty, empty, bundled).unwrap(),
        "bundled"
    );
    assert!(resolve_curseforge_key(None, empty, empty, None)
        .unwrap()
        .is_empty());
    assert!(resolve_curseforge_key(None, empty, || anyhow::bail!("unreadable"), bundled).is_err());
}

#[cfg(test)]
#[test]
fn removing_an_offline_account_without_tokens_does_not_create_a_vault() {
    let dir = tempfile::tempdir().unwrap();
    let vault = Vault::open(dir.path()).unwrap();
    vault.remove("offline").unwrap();
    assert!(!vault.path.exists());
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn failed_token_rotation_and_removal_keep_the_last_persisted_token() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::open(dir.path()).unwrap();
        let sample = |token: &str| Tokens {
            access: token.into(),
            ..Default::default()
        };
        vault.put("account", sample("old")).unwrap();
        let saved = dir.path().join("backup.dat");
        std::fs::rename(&vault.path, &saved).unwrap();
        std::fs::create_dir(&vault.path).unwrap();
        assert!(vault.put("account", sample("new")).is_err());
        assert!(vault.put("new account", sample("new")).is_err());
        assert!(vault.remove("account").is_err());
        assert_eq!(vault.get("account").unwrap().access, "old");
        assert!(vault.get("new account").is_none());
        std::fs::remove_dir(&vault.path).unwrap();
        std::fs::rename(saved, &vault.path).unwrap();
        assert_eq!(
            Vault::open(dir.path())
                .unwrap()
                .get("account")
                .unwrap()
                .access,
            "old"
        );
        vault.put("account", sample("new")).unwrap();
        assert_eq!(
            Vault::open(dir.path())
                .unwrap()
                .get("account")
                .unwrap()
                .access,
            "new"
        );
    }

    #[test]
    fn official_multiplayer_configuration_is_encrypted_and_reloadable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("playtogether.dat");
        assert!(read_playtogether_api_urls(&path, None)
            .unwrap_err()
            .to_string()
            .contains("尚未配置"));
        let bundled = Some(
            r#"{"api_url":"https://default.invalid/","fallback_api_urls":["https://backup.invalid"]}"#,
        );
        assert_eq!(
            read_playtogether_api_urls(&path, bundled).unwrap(),
            ["https://default.invalid", "https://backup.invalid"]
        );
        let sample = serde_json::json!({
            "api_url": "https://rooms.example.com",
            "shared_node_urls": ["wss://relay.example.com"]
        })
        .to_string();
        std::fs::write(&path, protect(sample.as_bytes()).unwrap()).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert!(!bytes
            .windows(sample.len())
            .any(|window| window == sample.as_bytes()));
        assert_eq!(
            read_playtogether_api_urls(&path, bundled).unwrap(),
            ["https://rooms.example.com"]
        );
        let sample = serde_json::json!({
            "api_url": "https://rooms.example.com",
            "fallback_api_urls": ["https://backup.example.com/"]
        })
        .to_string();
        std::fs::write(&path, protect(sample.as_bytes()).unwrap()).unwrap();
        assert_eq!(
            read_playtogether_api_urls(&path, None).unwrap(),
            ["https://rooms.example.com", "https://backup.example.com"]
        );
        for invalid in [
            r#"{"api_url":""}"#,
            r#"{"api_url":false}"#,
            "private-invalid-json",
        ] {
            std::fs::write(&path, protect(invalid.as_bytes()).unwrap()).unwrap();
            let error = format!(
                "{:#}",
                read_playtogether_api_urls(&path, bundled).unwrap_err()
            );
            assert!(error.contains("配置无效") && !error.contains(invalid));
        }
        std::fs::write(&path, b"corrupted-configuration-file").unwrap();
        assert!(read_playtogether_api_urls(&path, bundled).is_err());
    }

    #[test]
    fn service_credentials_are_encrypted_and_reloadable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("curseforge.dat");
        assert!(read_service_key(&path).unwrap().is_empty());
        let sample = "test-only-service-credential";
        std::fs::write(&path, protect(sample.as_bytes()).unwrap()).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert!(!bytes
            .windows(sample.len())
            .any(|window| window == sample.as_bytes()));
        assert_eq!(read_service_key(&path).unwrap(), sample);
        std::fs::write(&path, protect(b"replacement-test-credential").unwrap()).unwrap();
        assert_eq!(
            read_service_key(&path).unwrap(),
            "replacement-test-credential"
        );
        std::fs::write(&path, b"corrupted-credential-file").unwrap();
        assert!(read_service_key(&path).is_err());
    }

    #[test]
    fn credentials_round_trip_without_plaintext_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::open(dir.path()).unwrap();
        vault
            .put(
                "test",
                Tokens {
                    littleskin: None,
                    client_token: String::new(),
                    access: "sensitive-test-token".into(),
                    refresh: "refresh".into(),
                    expires_at: 1,
                },
            )
            .unwrap();
        let bytes = std::fs::read(dir.path().join("credentials.dat")).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("sensitive-test-token"));
        assert_eq!(
            Vault::open(dir.path()).unwrap().get("test").unwrap().access,
            "sensitive-test-token"
        );
    }
}
