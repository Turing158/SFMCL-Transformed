//! One immutable keyring key per credential file. Copies (backups and staged
//! migrations) keep their key, but rotate tokens only in their own file.
use super::Secrets;
use anyhow::{anyhow, bail, ensure, Context, Result};
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN},
    rand::{SecureRandom, SystemRandom},
};
use std::{fs, io::ErrorKind, path::Path};
use uuid::Uuid;
use zeroize::Zeroizing;

const MAGIC: &[u8] = b"SFMCL-T-vault\0\x01";
const PROFILE_END: usize = MAGIC.len() + 16;
const HEADER_END: usize = PROFILE_END + NONCE_LEN;
const SERVICE: &str = "com.sfmcl-t.minecraft-launcher.vault";
#[cfg(not(windows))]
pub(super) const CHANNEL_SERVICE: &str = "com.sfmcl-t.minecraft-launcher.channels";

pub(super) fn keyring_error(_: keyring::Error) -> anyhow::Error {
    if cfg!(target_os = "macos") {
        anyhow!("无法访问系统凭据库，请解锁登录钥匙串并允许启动器访问后重试")
    } else {
        anyhow!("无法访问系统凭据库，请启动桌面的 Secret Service 并解锁密钥环后重试")
    }
}

pub(super) fn entry(service: &str, account: &str) -> Result<keyring::Entry> {
    // Explicitly reject platforms where keyring would otherwise select its mock backend.
    ensure!(
        cfg!(any(target_os = "linux", target_os = "macos")),
        "当前平台缺少系统凭据后端"
    );
    keyring::Entry::new(service, account).map_err(keyring_error)
}

pub(super) trait Keys {
    fn get(&self, id: Uuid) -> Result<Zeroizing<Vec<u8>>>;
    fn set(&self, id: Uuid, key: &[u8]) -> Result<()>;
    fn remove(&self, id: Uuid) -> Result<()>;
}

#[derive(Default)]
pub(super) struct SystemKeys;

impl Keys for SystemKeys {
    fn get(&self, id: Uuid) -> Result<Zeroizing<Vec<u8>>> {
        match entry(SERVICE, &id.to_string())?.get_secret() {
            Ok(secret) => Ok(Zeroizing::new(secret)),
            Err(keyring::Error::NoEntry) => {
                bail!("当前系统用户没有此配置档的密钥，请从原用户恢复或还原非敏感资料后重新登录")
            }
            Err(error) => Err(keyring_error(error)),
        }
    }
    fn set(&self, id: Uuid, key: &[u8]) -> Result<()> {
        entry(SERVICE, &id.to_string())?
            .set_secret(key)
            .map_err(keyring_error)
    }
    fn remove(&self, id: Uuid) -> Result<()> {
        entry(SERVICE, &id.to_string())?
            .delete_credential()
            .map_err(keyring_error)
    }
}

struct ProfileKey {
    id: Uuid,
    bytes: Zeroizing<Vec<u8>>,
}

impl ProfileKey {
    fn cipher(&self) -> Result<LessSafeKey> {
        UnboundKey::new(&AES_256_GCM, &self.bytes)
            .map(LessSafeKey::new)
            .map_err(|_| anyhow!("配置档密钥长度无效"))
    }
}

fn random(bytes: &mut [u8]) -> Result<()> {
    SystemRandom::new()
        .fill(bytes)
        .map_err(|_| anyhow!("无法生成加密随机数"))
}

#[derive(Default)]
pub(super) struct AccountFile<K = SystemKeys> {
    keys: K,
}

impl<K: Keys> AccountFile<K> {
    fn load(&self, path: &Path) -> Result<(Secrets, Option<ProfileKey>)> {
        let mut file = match fs::read(path) {
            Ok(bytes) => Zeroizing::new(bytes),
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok((Secrets::default(), None)),
            Err(e) => return Err(e).context("无法读取账号凭据文件"),
        };
        ensure!(
            file.starts_with(MAGIC) && file.len() >= HEADER_END + AES_256_GCM.tag_len(),
            "账号凭据格式无效或来自其他系统，请从原用户恢复或还原非敏感资料后重新登录"
        );
        let id = Uuid::from_slice(&file[MAGIC.len()..PROFILE_END])?;
        let key = ProfileKey {
            id,
            bytes: self.keys.get(id)?,
        };
        let (header, ciphertext) = file.split_at_mut(HEADER_END);
        let nonce =
            Nonce::try_assume_unique_for_key(&header[PROFILE_END..]).expect("fixed nonce length");
        let plaintext = key
            .cipher()?
            .open_in_place(nonce, Aad::from(&header[..PROFILE_END]), ciphertext)
            .map_err(|_| anyhow!("账号凭据校验失败，请保留原文件并从备份恢复"))?;
        let secrets = serde_json::from_slice(plaintext).map_err(|_| anyhow!("账号凭据内容无效"))?;
        Ok((secrets, Some(key)))
    }

    pub(super) fn read<T>(&mut self, path: &Path, query: impl FnOnce(&Secrets) -> T) -> Result<T> {
        Ok(query(&self.load(path)?.0))
    }

    pub(super) fn update(
        &mut self,
        path: &Path,
        change: impl FnOnce(&mut Secrets) -> bool,
    ) -> Result<()> {
        let (mut secrets, existing) = self.load(path)?;
        if !change(&mut secrets) {
            return Ok(());
        }
        let fresh = existing.is_none();
        let key = match existing {
            Some(key) => key,
            None => {
                let mut bytes = Zeroizing::new(vec![0; 32]);
                random(&mut bytes)?;
                ProfileKey {
                    id: Uuid::new_v4(),
                    bytes,
                }
            }
        };
        let mut header = MAGIC.to_vec();
        header.extend_from_slice(key.id.as_bytes());
        let mut nonce = [0; NONCE_LEN];
        random(&mut nonce)?;
        let mut ciphertext = Zeroizing::new(serde_json::to_vec(&secrets)?);
        key.cipher()?
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(&header),
                &mut *ciphertext,
            )
            .map_err(|_| anyhow!("无法加密账号凭据"))?;
        header.extend_from_slice(&nonce);
        header.extend_from_slice(&ciphertext);
        if fresh {
            self.keys.set(key.id, &key.bytes)?;
        }
        if let Err(error) = crate::paths::atomic_write(path, &header) {
            if fresh {
                self.keys
                    .remove(key.id)
                    .context("写入失败，无法回收新建的配置档密钥")?;
            }
            return Err(error);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        cell::{Cell, RefCell},
        collections::HashMap,
    };

    #[derive(Default)]
    struct TestKeys {
        keys: RefCell<HashMap<Uuid, Vec<u8>>>,
        locked: Cell<bool>,
        fail_publish: RefCell<Option<std::path::PathBuf>>,
    }
    impl Keys for TestKeys {
        fn get(&self, id: Uuid) -> Result<Zeroizing<Vec<u8>>> {
            ensure!(!self.locked.get(), "locked");
            Ok(Zeroizing::new(
                self.keys.borrow().get(&id).context("missing")?.clone(),
            ))
        }
        fn set(&self, id: Uuid, key: &[u8]) -> Result<()> {
            ensure!(!self.locked.get(), "locked");
            assert!(self.keys.borrow_mut().insert(id, key.into()).is_none());
            if let Some(path) = self.fail_publish.take() {
                fs::create_dir(path)?;
            }
            Ok(())
        }
        fn remove(&self, id: Uuid) -> Result<()> {
            self.keys.borrow_mut().remove(&id);
            Ok(())
        }
    }
    fn save(file: &mut AccountFile<TestKeys>, path: &Path, value: &str) -> Result<()> {
        file.update(path, |s| {
            s.tokens.insert(
                "account".into(),
                super::super::Tokens {
                    access: value.into(),
                    ..Default::default()
                },
            );
            true
        })
    }
    fn token(file: &mut AccountFile<TestKeys>, path: &Path) -> Result<String> {
        file.read(path, |s| s.tokens["account"].access.clone())
    }
    #[test]
    fn lock_restart_rotation_and_independent_profile_copies() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("original.dat");
        let copy = dir.path().join("restored.dat");
        let other = dir.path().join("other.dat");
        let mut file = AccountFile::<TestKeys>::default();
        file.keys.locked.set(true);
        assert!(save(&mut file, &original, "synthetic-token-one").is_err());
        assert!(!original.exists());
        file.keys.locked.set(false);
        save(&mut file, &original, "synthetic-token-one").unwrap();
        let bytes = fs::read(&original).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("synthetic-token"));
        fs::copy(&original, &copy).unwrap();
        save(&mut file, &other, "other").unwrap();
        assert_eq!(file.keys.keys.borrow().len(), 2);
        let mut reopened = AccountFile { keys: file.keys };
        reopened.keys.locked.set(true);
        assert!(token(&mut reopened, &original).is_err());
        assert!(save(&mut reopened, &original, "lost").is_err());
        assert!(reopened
            .update(&original, |s| s.tokens.remove("account").is_some())
            .is_err());
        assert_eq!(fs::read(&original).unwrap(), bytes);
        reopened.keys.locked.set(false);
        save(&mut reopened, &copy, "rotated").unwrap();
        assert_eq!(token(&mut reopened, &copy).unwrap(), "rotated");
        assert_eq!(
            token(&mut reopened, &original).unwrap(),
            "synthetic-token-one"
        );
        assert_eq!(token(&mut reopened, &other).unwrap(), "other");
        reopened
            .update(&copy, |s| s.tokens.remove("account").is_some())
            .unwrap();
        assert!(reopened.read(&copy, |s| s.tokens.is_empty()).unwrap());
        assert_eq!(reopened.keys.keys.borrow().len(), 2);
    }
    #[test]
    fn foreign_or_tampered_ciphertext_is_preserved_and_failed_creation_cleans_up_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("credentials.dat");
        let mut file = AccountFile::<TestKeys>::default();
        file.keys.fail_publish.replace(Some(path.clone()));
        assert!(save(&mut file, &path, "test").is_err());
        assert!(file.keys.keys.borrow().is_empty());
        fs::remove_dir(&path).unwrap();
        save(&mut file, &path, "test").unwrap();
        let mut bytes = fs::read(&path).unwrap();
        assert!(save(&mut AccountFile::<TestKeys>::default(), &path, "wrong-user").is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
        *bytes.last_mut().unwrap() ^= 1;
        for invalid in [&bytes[..], b"legacy DPAPI"] {
            fs::write(&path, invalid).unwrap();
            assert!(save(&mut file, &path, "replacement").is_err());
            assert_eq!(fs::read(&path).unwrap(), invalid);
        }
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    #[ignore = "requires an unlocked disposable desktop keyring"]
    fn system_keyring_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("credentials.dat");
        let mut file = AccountFile::<SystemKeys>::default();
        file.update(&path, |s| {
            s.tokens.insert("fixture".into(), Default::default());
            true
        })
        .unwrap();
        let id = Uuid::from_slice(&fs::read(&path).unwrap()[MAGIC.len()..PROFILE_END]).unwrap();
        struct Cleanup(Uuid);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = SystemKeys.remove(self.0);
            }
        }
        let cleanup = Cleanup(id);
        let mut reopened = AccountFile::<SystemKeys>::default();
        assert!(reopened
            .read(&path, |s| s.tokens.contains_key("fixture"))
            .unwrap());
        reopened
            .update(&path, |s| s.tokens.remove("fixture").is_some())
            .unwrap();
        assert!(file.read(&path, |s| s.tokens.is_empty()).unwrap());
        drop(cleanup);
        assert!(file.read(&path, |_| ()).is_err());
    }
}
