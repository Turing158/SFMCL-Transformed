use super::*;
use crate::{brand::PRODUCT_NAME, updates::Package};
use std::{ffi::CString, os::unix::ffi::OsStrExt, os::unix::fs::PermissionsExt};

pub const PACKAGE: Package = Package::Dmg;
pub const PAYLOAD: &str = "payload.dmg";
pub const INSTALL_MESSAGE: &str = "正在准备替换原位置的应用，启动器将自动重新打开";

const BUNDLE_ID: &str = "com.sfmcl-t.minecraft-launcher";

fn bundle_for(exe: &Path) -> Result<&Path> {
    let bundle = exe.ancestors().nth(3).context("找不到当前应用包")?;
    ensure!(
        bundle
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("app"))
            && bundle.join("Contents/MacOS").join(PRODUCT_NAME) == exe,
        "请从安装后的 SFMCL-T 应用启动更新"
    );
    Ok(bundle)
}

fn plist_value(bundle: &Path, field: &str) -> Result<String> {
    checked_output(
        Command::new("/usr/bin/plutil")
            .args(["-extract", field, "raw", "--"])
            .arg(bundle.join("Contents/Info.plist")),
        "无法读取应用包信息",
    )
}

fn bundle_program(bundle: &Path) -> Result<PathBuf> {
    let program = bundle.join("Contents/MacOS").join(PRODUCT_NAME);
    let metadata = fs::metadata(&program)?;
    ensure!(
        fs::symlink_metadata(bundle)?.is_dir()
            && program.canonicalize()? == program
            && metadata.is_file()
            && metadata.permissions().mode() & 0o111 != 0,
        "应用包的程序路径或权限无效"
    );
    ensure!(
        plist_value(bundle, "CFBundleIdentifier")? == BUNDLE_ID
            && plist_value(bundle, "CFBundleExecutable")? == PRODUCT_NAME,
        "应用包与 SFMCL-T 不匹配"
    );
    Ok(program)
}

pub(super) fn validate_target(target: &Path) -> Result<()> {
    let bundle = bundle_for(target)?;
    bundle_program(bundle)?;
    let parent = bundle.parent().context("缺少应用所在目录")?;
    let parent = CString::new(parent.as_os_str().as_bytes())?;
    ensure!(
        unsafe { libc::access(parent.as_ptr(), libc::W_OK | libc::X_OK) } == 0,
        "应用所在目录不可写，请将 SFMCL-T 安装到有写入权限的应用程序目录，或手动替换新版"
    );
    Ok(())
}

struct MountedDmg {
    path: PathBuf,
    attached: bool,
}

impl MountedDmg {
    fn attach(run: &Path) -> Result<Self> {
        let path = run.join("dmg-mount");
        fs::create_dir(&path)?;
        let mount = Self {
            path,
            attached: true,
        };
        checked_output(
            Command::new("/usr/bin/hdiutil")
                .args([
                    "attach",
                    "-readonly",
                    "-nobrowse",
                    "-noautoopen",
                    "-mountpoint",
                ])
                .arg(&mount.path)
                .arg(run.join(PAYLOAD)),
            "无法挂载更新 DMG",
        )?;
        Ok(mount)
    }

    fn detach(&mut self) -> Result<()> {
        if self.attached {
            checked_output(
                Command::new("/usr/bin/hdiutil")
                    .arg("detach")
                    .arg(&self.path),
                "无法卸载更新 DMG",
            )?;
            self.attached = false;
        }
        Ok(())
    }
}

impl Drop for MountedDmg {
    fn drop(&mut self) {
        let _ = self.detach();
        let _ = fs::remove_dir(&self.path);
    }
}

enum Signature {
    Unsigned,
    AdHoc,
    DeveloperId(String),
}

fn signature(app: &Path) -> Result<Signature> {
    let output = output(
        Command::new("/usr/bin/codesign")
            .args(["--display", "--verbose=4"])
            .arg(app),
        "无法读取应用签名",
    )?;
    let details = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() && details.contains("code object is not signed at all") {
        return Ok(Signature::Unsigned);
    }
    ensure!(
        output.status.success(),
        "无法读取应用签名：{}",
        details.trim()
    );
    let team = details
        .lines()
        .find_map(|line| line.strip_prefix("TeamIdentifier="));
    match team {
        Some("not set") => Ok(Signature::AdHoc),
        Some(team)
            if team.len() == 10
                && team
                    .bytes()
                    .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit()) =>
        {
            Ok(Signature::DeveloperId(team.to_owned()))
        }
        _ => bail!("应用签名缺少有效的团队标识"),
    }
}

fn verify_signature(app: &Path, original: Signature) -> Result<()> {
    let candidate = signature(app)?;
    match original {
        Signature::DeveloperId(expected) => ensure!(
            matches!(&candidate, Signature::DeveloperId(team) if *team == expected),
            "新版应用的签名团队与当前启动器不匹配"
        ),
        Signature::AdHoc => ensure!(
            !matches!(candidate, Signature::Unsigned),
            "新版应用缺少代码签名"
        ),
        Signature::Unsigned => {}
    }
    let mut cmd = Command::new("/usr/bin/codesign");
    cmd.args(["--verify", "--deep", "--strict"]);
    match candidate {
        Signature::Unsigned => return Ok(()),
        Signature::AdHoc => {}
        Signature::DeveloperId(ref team) => {
            cmd.arg("-R").arg(format!(
                "=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"{team}\" and identifier \"{BUNDLE_ID}\""
            ));
        }
    }
    checked_output(cmd.arg(app), "新版应用的代码签名校验失败")?;
    if matches!(candidate, Signature::DeveloperId(_)) {
        checked_output(
            Command::new("/usr/sbin/spctl")
                .args(["--assess", "--type", "execute"])
                .arg(app),
            "新版应用未通过 Gatekeeper 验证",
        )?;
    }
    Ok(())
}

fn verify_architecture(exe: &Path) -> Result<()> {
    let expected = match std::env::consts::ARCH {
        "x86_64" => "x86_64",
        "aarch64" => "arm64",
        _ => bail!("暂不支持此架构的自动更新"),
    };
    let kind = checked_output(
        Command::new("/usr/bin/file").arg("-b").arg(exe),
        "无法读取新版应用的架构",
    )?;
    ensure!(
        kind.starts_with("Mach-O")
            && kind
                .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                .any(|cpu| cpu == expected),
        "新版应用与当前启动器的架构不匹配"
    );
    Ok(())
}

fn swap_bundles(original: &Path, staged: &Path) -> Result<()> {
    let original = CString::new(original.as_os_str().as_bytes())?;
    let staged = CString::new(staged.as_os_str().as_bytes())?;
    // A same-volume atomic exchange leaves the original at its path if replacement fails.
    let result = unsafe { libc::renamex_np(original.as_ptr(), staged.as_ptr(), libc::RENAME_SWAP) };
    if result != 0 {
        return Err(std::io::Error::last_os_error())
            .context("无法原位替换应用，请检查安装目录权限或手动更新");
    }
    Ok(())
}

pub(super) fn install(run: &Path, plan: &Plan) -> Result<()> {
    validate_target(&plan.target)?;
    let bundle = bundle_for(&plan.target)?;
    let original_signature = signature(bundle)?;
    let stage = tempfile::Builder::new()
        .prefix(".sfmcl-t-update-")
        .tempdir_in(bundle.parent().context("缺少应用所在目录")?)
        .context("无法写入启动器所在目录，请检查权限")?;
    let app_name = format!("{PRODUCT_NAME}.app");
    let staged = stage.path().join(&app_name);
    let mut dmg = MountedDmg::attach(run)?;
    let source = dmg.path.join(&app_name);
    bundle_program(&source)?;
    checked_output(
        Command::new("/usr/bin/ditto").arg(&source).arg(&staged),
        "无法复制新版应用",
    )?;
    dmg.detach()?;
    let program = bundle_program(&staged)?;
    ensure!(
        plist_value(&staged, "CFBundleShortVersionString")? == plan.version,
        "DMG 内的应用版本与发布版本不匹配"
    );
    verify_architecture(&program)?;
    verify_signature(&staged, original_signature)?;
    verify_original(plan)?;
    swap_bundles(bundle, &staged)?;
    Ok(())
}

pub(super) fn restart_program(original: &Path) -> PathBuf {
    original.to_owned()
}
