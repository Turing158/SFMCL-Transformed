use super::*;
use crate::updates::Package;
use semver::Version;

pub const PACKAGE: Package = Package::Deb;
pub const PAYLOAD: &str = "payload.deb";
pub const INSTALL_MESSAGE: &str = "即将通过系统包管理器安装，可能需要管理员授权";

const DEB_NAME: &str = "sfmcl-t";
const PROGRAMS: [&str; 2] = ["/usr/bin/sfmcl-t", "/usr/bin/SFMCL-T"];
const APT: &str = "/usr/bin/apt-get";
const PKEXEC: &str = "/usr/bin/pkexec";

pub(super) fn validate_target(target: &Path) -> Result<()> {
    ensure!(
        package_program()? == target,
        "当前启动器不是通过 DEB 安装的发行版"
    );
    ensure!(Path::new(APT).is_file(), "系统缺少 APT，请手动安装新版 DEB");
    ensure!(
        is_root() || Path::new(PKEXEC).is_file(),
        "系统缺少 pkexec，请安装系统授权组件或手动安装新版 DEB"
    );
    Ok(())
}

fn is_root() -> bool {
    unsafe { libc::geteuid() == 0 }
}

fn package_program() -> Result<PathBuf> {
    let files = checked_output(
        Command::new("/usr/bin/dpkg-query").args(["--listfiles", DEB_NAME]),
        "无法读取已安装的 SFMCL-T DEB",
    )?;
    for path in PROGRAMS {
        if files.lines().any(|line| line == path) && Path::new(path).is_file() {
            return Ok(fs::canonicalize(path)?);
        }
    }
    bail!("找不到 DEB 安装的启动器程序")
}

fn installed_package() -> Result<(String, String, String)> {
    let fields = checked_output(
        Command::new("/usr/bin/dpkg-query").args([
            "--showformat=${db:Status-Status}\t${Version}\t${Architecture}",
            "--show",
            DEB_NAME,
        ]),
        "无法读取当前安装的 DEB 版本",
    )?;
    let mut fields = fields.split('\t');
    let (Some(status), Some(version), Some(arch), None) =
        (fields.next(), fields.next(), fields.next(), fields.next())
    else {
        bail!("已安装 DEB 的版本信息无效");
    };
    Ok((status.into(), version.into(), arch.into()))
}

fn verify_deb(payload: &Path, version: &str, arch: &str) -> Result<()> {
    let fields = checked_output(
        Command::new("/usr/bin/dpkg-deb")
            .arg("--field")
            .arg(payload)
            .args(["Package", "Version", "Architecture"]),
        "无法读取更新包信息",
    )?;
    for (field, expected) in [
        ("Package", DEB_NAME),
        ("Version", version),
        ("Architecture", arch),
    ] {
        let actual = fields.lines().find_map(|line| {
            line.split_once(':')
                .filter(|(key, _)| *key == field)
                .map(|(_, value)| value.trim())
        });
        ensure!(
            actual == Some(expected),
            "DEB 的 {field} 与当前启动器或发布版本不匹配"
        );
    }
    Ok(())
}

pub(super) fn install(run: &Path, plan: &Plan) -> Result<()> {
    validate_target(&plan.target)?;
    let arch = match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        _ => bail!("暂不支持此架构的自动更新"),
    };
    let payload = run.join(PAYLOAD);
    verify_deb(&payload, &plan.version, arch)?;
    let (_, current, installed_arch) = installed_package()?;
    ensure!(installed_arch == arch, "当前 DEB 的架构与启动器不匹配");
    ensure!(
        Version::parse(&plan.version)?
            .cmp_precedence(&Version::parse(&current)?)
            .is_gt(),
        "当前安装的版本已变化，请重新检测更新"
    );
    // A DEB revision such as -rc.1 sorts after the corresponding stable version in dpkg.
    // Permit this APT operation only after checking the upgrade with SemVer above.
    let order = output(
        Command::new("/usr/bin/dpkg").args(["--compare-versions", &current, "gt", &plan.version]),
        "无法比较 DEB 版本",
    )?;
    ensure!(
        matches!(order.status.code(), Some(0 | 1)),
        "无法比较 DEB 版本"
    );

    let use_polkit = !is_root();
    let mut cmd = if use_polkit {
        let mut command = Command::new(PKEXEC);
        command.args(["--disable-internal-agent", APT]);
        command
    } else {
        Command::new(APT)
    };
    cmd.args([
        "-y",
        "--no-remove",
        "--no-install-recommends",
        "-o",
        "Dpkg::Use-Pty=0",
    ]);
    if order.status.success() {
        cmd.arg("--allow-downgrades");
    }
    let installed = output(cmd.arg("install").arg(&payload), "无法启动系统包管理器")?;
    if use_polkit && matches!(installed.status.code(), Some(126 | 127)) {
        bail!("未获得安装授权，请在桌面授权窗口确认，或手动安装新版 DEB");
    }
    ensure!(
        installed.status.success(),
        "APT 安装失败（{}）：{}",
        installed.status,
        String::from_utf8_lossy(&installed.stderr).trim()
    );
    let (status, version, installed_arch) = installed_package()?;
    ensure!(
        status == "installed" && version == plan.version && installed_arch == arch,
        "包管理器未确认新版启动器已安装"
    );
    package_program()?;
    Ok(())
}

pub(super) fn restart_program(original: &Path) -> PathBuf {
    package_program().unwrap_or_else(|_| original.to_owned())
}
