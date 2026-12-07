use super::*;
use anyhow::{ensure, Context};
use sha1::{Digest, Sha1};

// The normal suite is offline. The opt-in test can also read an already verified
// archive cache with mc-<version>.json and game/libraries/... under the same root.
async fn verified(
    client: &reqwest::Client,
    relative: &str,
    url: &str,
    hash: &str,
) -> Result<Vec<u8>> {
    let bytes = if let Some(cache) = std::env::var_os("SFMCL_TEST_LWJGL_CACHE") {
        fs::read(safe_join(Path::new(&cache), relative)?)?
    } else {
        client
            .get(url)
            .send()
            .await?
            .error_for_status()?
            .bytes()
            .await?
            .to_vec()
    };
    ensure!(
        hex::encode(Sha1::digest(&bytes)) == hash,
        "Checksum mismatch for {relative}"
    );
    Ok(bytes)
}

async fn manifest(client: &reqwest::Client, id: &str, sha: &str, group: &str) -> Result<Value> {
    let url = format!("https://piston-meta.mojang.com/v1/packages/{sha}/{id}.json");
    let mut value: Value =
        serde_json::from_slice(&verified(client, &format!("mc-{id}.json"), &url, sha).await?)?;
    value["libraries"]
        .as_array_mut()
        .unwrap()
        .retain(|l| l["name"].as_str().unwrap().starts_with(group));
    Ok(value)
}

async fn install_lib(client: &reqwest::Client, root: &Path, lib: &Library) -> Result<()> {
    let path = safe_join(root, &lib.file.path)?;
    let bytes = verified(
        client,
        &format!("game/{}", lib.file.path),
        &lib.file.url,
        lib.file
            .sha1
            .as_deref()
            .context("Missing pinned library hash")?,
    )
    .await?;
    fs::create_dir_all(path.parent().unwrap())?;
    fs::write(path, bytes)?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires Mojang/Maven archives or SFMCL_TEST_LWJGL_CACHE"]
async fn stock_1_20_1_uses_seven_real_linux_arm64_native_jars() -> Result<()> {
    check_arm64_archives("1.20.1", "b5489b3b37d583dd6d6e6c4b8db4e02784b01efb", 7).await
}

#[tokio::test]
#[ignore = "requires Mojang/Maven archives or SFMCL_TEST_LWJGL_CACHE"]
async fn stock_1_21_1_uses_eight_real_linux_arm64_native_jars() -> Result<()> {
    check_arm64_archives("1.21.1", "ff28881989ffb510d0a02b605b0aeff6aebc314b", 8).await
}

async fn check_arm64_archives(id: &str, sha: &str, expected_count: usize) -> Result<()> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .build()?;
    let manifest = manifest(&client, id, sha, "org.lwjgl:").await?;
    let libs = platform("linux", "arm64").libraries(&manifest)?;
    libs.check_compatible()?;
    ensure!(libs.files.len() == expected_count * 2);
    let temp = tempfile::tempdir()?;
    let mut count = 0;
    for lib in &libs.files {
        ensure!(!lib.file.path.ends_with("-natives-linux.jar"));
        if !lib.file.path.ends_with("-natives-linux-arm64.jar") {
            continue;
        }
        ensure!(!lib.native);
        install_lib(&client, temp.path(), lib).await?;
        let path = safe_join(temp.path(), &lib.file.path)?;
        ensure!(Some(path.metadata()?.len()) == lib.file.size);
        let mut archive = zip::ZipArchive::new(fs::File::open(path)?)?;
        let files: Vec<_> = archive
            .file_names()
            .filter(|name| name.ends_with(".so"))
            .map(str::to_owned)
            .collect();
        ensure!(!files.is_empty(), "No ELF library in {}", lib.file.path);
        for name in files {
            let mut bytes = Vec::new();
            std::io::Read::read_to_end(&mut archive.by_name(&name)?, &mut bytes)?;
            ensure!(libs.target.binary_matches(&name, &bytes) == Some(true));
            println!("{}: {name} is Linux ARM64", lib.file.path);
        }
        count += 1;
    }
    ensure!(count == expected_count);
    Ok(())
}

#[tokio::test]
#[ignore = "requires JAVA_HOME and Mojang/Maven archives or SFMCL_TEST_LWJGL_CACHE"]
async fn upstream_archives_and_real_jvm_load() -> Result<()> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .build()?;
    let home = std::env::var("JAVA_HOME")?;
    let java = java::probe(&home).await?;
    let target = GamePlatform::for_jvm(&java.architecture);
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("游戏 LWJGL");
    for (id, sha, group, linux_lib, mac_lib) in [
        (
            "1.12.2",
            "832d95b9f40699d4961394dcf6cf549e65f15dc5",
            "org.lwjgl.lwjgl:lwjgl-platform:",
            "liblwjgl64.so",
            "liblwjgl.dylib",
        ),
        (
            "1.16.5",
            "fba9f7833e858a1257d810d21a3a9e3c967f9077",
            "org.lwjgl:lwjgl-glfw:",
            "libglfw.so",
            "libglfw.dylib",
        ),
    ] {
        let legacy = manifest(&client, id, sha, group).await?;
        for (os, name) in [("linux", linux_lib), ("osx", mac_lib)] {
            let libs = platform(os, "x64").libraries(&legacy)?;
            for lib in libs.files.iter().filter(|l| l.native) {
                install_lib(&client, &root, lib).await?;
            }
            let dir = libs.extract_for_launch(&root, id)?;
            ensure!(libs.target.binary_matches(name, &fs::read(dir.join(name))?) == Some(true));
            let arm = platform(os, "arm64").libraries(&legacy)?;
            ensure!(arm
                .extract_for_launch(&root, id)
                .unwrap_err()
                .to_string()
                .contains("arm64"));
            println!("{id} {os}: extracted {name} for x64, rejected the archive for ARM64");
        }
    }

    let mut modern = manifest(
        &client,
        "1.20.1",
        "b5489b3b37d583dd6d6e6c4b8db4e02784b01efb",
        "org.lwjgl:lwjgl:",
    )
    .await?;
    for (os, arch) in [
        ("linux", "x64"),
        ("linux", "arm64"),
        ("osx", "x64"),
        ("osx", "arm64"),
    ] {
        let libs = platform(os, arch).libraries(&modern)?;
        libs.check_compatible()?;
        ensure!(libs.files.len() == 2);
        let lib = &libs.files[1];
        install_lib(&client, &root, lib).await?;
        let mut archive = zip::ZipArchive::new(fs::File::open(safe_join(&root, &lib.file.path)?)?)?;
        let native = archive
            .file_names()
            .find(|s| s.ends_with(".so") || s.ends_with(".dylib"))
            .context("Missing JNI library")?
            .to_owned();
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(&mut archive.by_name(&native)?, &mut bytes)?;
        ensure!(libs.target.binary_matches(&native, &bytes) == Some(true));
        println!("3.3.1 {os}/{arch}: {native}");
    }
    // Run the real JVM with arguments from the game launcher, using a small JNI
    // call as the main class so this check also works on headless native runners.
    let libs = target.libraries(&modern)?;
    libs.check_compatible()?;
    ensure!(libs.files.len() == 2);
    for lib in &libs.files {
        install_lib(&client, &root, lib).await?;
    }
    let classes = root.join("versions/Probe");
    fs::create_dir_all(&classes)?;
    let source = classes.join("NativeProbe.java");
    fs::write(&source, "import org.lwjgl.system.*; public class NativeProbe { public static void main(String[] a) { Library.initialize(); java.nio.ByteBuffer b=MemoryUtil.memAlloc(8); b.putLong(0,42L); if(b.getLong(0)!=42L)throw new AssertionError(); MemoryUtil.memFree(b); System.out.println(\"LWJGL JNI OK\"); } }")?;
    let javac =
        Path::new(&home)
            .join("bin")
            .join(if cfg!(windows) { "javac.exe" } else { "javac" });
    let compiled = java::command(javac)
        .arg("-cp")
        .arg(root.join(&libs.files[0].file.path))
        .arg(&source)
        .output()
        .await?;
    ensure!(
        compiled.status.success(),
        "javac: {}",
        String::from_utf8_lossy(&compiled.stderr)
    );
    let mut zip = zip::ZipWriter::new(fs::File::create(classes.join("Probe.jar"))?);
    zip.start_file(
        "NativeProbe.class",
        zip::write::SimpleFileOptions::default(),
    )?;
    zip.write_all(&fs::read(classes.join("NativeProbe.class"))?)?;
    zip.finish()?;
    modern["mainClass"] = json!("NativeProbe");
    modern["jar"] = json!("Probe");
    modern["arguments"]["game"] = json!([]);
    libs.extract_for_launch(&root, "Probe")?;
    let args = build_for(
        &root,
        "Probe",
        &modern,
        &Settings::default(),
        &identity(),
        256,
        &libs,
    )?;
    let output = java::command(java.path)
        .args(args)
        .current_dir(&classes)
        .output()
        .await?;
    ensure!(
        output.status.success(),
        "JVM: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    ensure!(String::from_utf8_lossy(&output.stdout).contains("LWJGL JNI OK"));
    println!(
        "Java {} {}: allocated, read and freed native memory",
        java.version, java.architecture
    );
    Ok(())
}
