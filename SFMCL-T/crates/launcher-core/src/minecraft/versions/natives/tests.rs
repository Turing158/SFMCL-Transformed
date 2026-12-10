use super::*;
use crate::minecraft::arguments::{build_for, Identity};
use serde_json::json;
use std::{fs, io::Write};

mod upstream;

fn platform(os: &'static str, arch: &str) -> GamePlatform {
    GamePlatform {
        os,
        arch: arch.into(),
    }
}

fn identity() -> Identity<'static> {
    Identity {
        name: "Alex",
        uuid: "test",
        access_token: "",
        online: false,
        yggdrasil: false,
    }
}

#[test]
fn maven_natives_and_arguments_follow_the_jvm_for_the_whole_launch() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path().join("游戏 with spaces");
    let mut version = json!({"mainClass":"Game","libraries":[{"name":"org.lwjgl:lwjgl:3"}],
        "arguments":{"jvm":[{"rules":[{"action":"allow","os":{"name":"osx"}}],"value":"-XstartOnFirstThread"},
                            {"rules":[{"action":"allow","os":{"arch":"x86"}}],"value":"-Xss1M"},
                            "-Djava.library.path=${natives_directory}","-cp","${classpath}"]}});
    for (os, classifier) in [
        ("osx", "macos"),
        ("osx", "macos-arm64"),
        ("linux", "linux"),
        ("windows", "windows"),
        ("windows", "windows-x86"),
        ("windows", "windows-arm64"),
    ] {
        version["libraries"].as_array_mut().unwrap().push(json!({"name":format!("org.lwjgl:lwjgl:3:natives-{classifier}"),"rules":[{"action":"allow","os":{"name":os}}]}));
    }
    fs::create_dir_all(root.join("versions/Test")).unwrap();
    let client = safe_join(&root, "versions/Test/Test.jar").unwrap();
    fs::write(&client, []).unwrap();
    for (os, arch, classifier) in [
        ("linux", "x64", "linux"),
        ("osx", "arm64", "macos-arm64"),
        ("osx", "x64", "macos"),
        ("windows", "x64", "windows"),
        ("windows", "x86", "windows-x86"),
        ("windows", "arm64", "windows-arm64"),
    ] {
        let libs = platform(os, arch).libraries(&version).unwrap();
        assert_eq!(libs.files.len(), 2);
        assert!(libs.files[1]
            .file
            .path
            .ends_with(&format!("-natives-{classifier}.jar")));
        for lib in &libs.files {
            let path = root.join(&lib.file.path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, []).unwrap();
        }
        let cache = libs.extract_for_launch(&root, "Test").unwrap();
        assert_eq!(
            cache,
            root.join("versions/Test/natives")
                .join(format!("{os}-{arch}"))
        );
        let args = build_for(
            &root,
            "Test",
            &version,
            &Settings::default(),
            &identity(),
            512,
            &libs,
        )
        .unwrap();
        let paths: Vec<_> = libs
            .files
            .iter()
            .map(|l| safe_join(&root, &l.file.path).unwrap())
            .chain([client.clone()])
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        let cp = args.iter().position(|s| s == "-cp").unwrap();
        assert_eq!(
            args[cp + 1],
            paths.join(if os == "windows" { ";" } else { ":" })
        );
        assert!(args.contains(&format!("-Djava.library.path={}", cache.display())));
        assert_eq!(args.contains(&"-XstartOnFirstThread".into()), os == "osx");
        assert_eq!(args.contains(&"-Xss1M".into()), arch == "x86");
    }
    let arm = platform("linux", "arm64");
    let error = arm
        .libraries(&version)
        .unwrap()
        .check_compatible()
        .unwrap_err()
        .to_string();
    assert!(error.contains("arm64") && error.contains("x64") && error.contains("org.lwjgl:lwjgl"));
    version["libraries"].as_array_mut().unwrap().push(json!({"name":"org.lwjgl:lwjgl:3:natives-linux","rules":[{"action":"allow","os":{"name":"linux","arch":"aarch64"}}]}));
    arm.libraries(&version).unwrap().check_compatible().unwrap();
}

fn elf(machine: u16) -> Vec<u8> {
    let mut bytes = vec![0; 64];
    bytes[..6].copy_from_slice(b"\x7fELF\x02\x01");
    bytes[4] = if machine == 3 { 1 } else { 2 };
    bytes[18..20].copy_from_slice(&machine.to_le_bytes());
    bytes
}

#[test]
fn missing_linux_arm64_native_uses_only_the_matching_upstream_lwjgl_build() {
    let path = "org/lwjgl/lwjgl/3.3.1/lwjgl-3.3.1";
    let binding = json!({"name":"org.lwjgl:lwjgl:3.3.1", "downloads":{"artifact":{
        "path":format!("{path}.jar"), "url":format!("https://libraries.minecraft.net/{path}.jar"),
        "sha1":"ae58664f88e18a9bb2c77b063833ca7aaec484cb"}}});
    let x64 = json!({"name":"org.lwjgl:lwjgl:3.3.1:natives-linux",
        "rules":[{"action":"allow","os":{"name":"linux"}}], "downloads":{"artifact":{
        "path":format!("{path}-natives-linux.jar"), "url":format!("https://libraries.minecraft.net/{path}-natives-linux.jar"),
        "sha1":"1de885aba434f934201b99f2f1afb142036ac189"}}});
    let arm = platform("linux", "arm64");
    let mut version = json!({"libraries":[binding, x64]});
    let selected = arm.libraries(&version).unwrap();
    selected.check_compatible().unwrap();
    let fallback = &selected.files[1];
    assert!(!fallback.native);
    assert_eq!(
        fallback.file.path,
        format!("libraries/{path}-natives-linux-arm64.jar")
    );
    assert_eq!(
        fallback.file.url,
        format!("https://repo.maven.apache.org/maven2/{path}-natives-linux-arm64.jar")
    );
    assert_eq!(
        fallback.file.sha1.as_deref(),
        Some("b597401014acb7196c76d97e15a6288f54f1f692")
    );
    assert_eq!(fallback.file.size, Some(86308));
    let x64_files = platform("linux", "x64").libraries(&version).unwrap().files;
    assert_eq!(
        x64_files[1].file.path,
        format!("libraries/{path}-natives-linux.jar")
    );

    let explicit = json!({"name":"org.lwjgl:lwjgl:3.3.1:natives-linux-arm64",
        "downloads":{"artifact":{"path":"custom.jar","url":"https://example.invalid/custom.jar"}}});
    version["libraries"].as_array_mut().unwrap().push(explicit);
    let selected = arm.libraries(&version).unwrap();
    selected.check_compatible().unwrap();
    assert_eq!(selected.files[1].file.path, "libraries/custom.jar");
    version["libraries"][2]["rules"] = json!([{"action":"disallow","os":{"name":"linux"}}]);
    assert!(arm.libraries(&version).unwrap().check_compatible().is_err());

    version["libraries"].as_array_mut().unwrap().pop();
    let mut modified = version.clone();
    modified["libraries"][0]["downloads"]["artifact"]["sha1"] = json!("modified");
    assert!(arm
        .libraries(&modified)
        .unwrap()
        .check_compatible()
        .is_err());
    version["libraries"][0]["name"] = json!("org.lwjgl:lwjgl:3.3.3");
    assert!(arm.libraries(&version).unwrap().check_compatible().is_err());
}

#[test]
fn stock_1_21_1_selects_eight_verified_arm64_modules_without_changing_x64() {
    let version: Value =
        serde_json::from_str(include_str!("tests/fixtures/mc-1.21.1-lwjgl.json")).unwrap();
    let arm = platform("linux", "arm64");
    let selected = arm.libraries(&version).unwrap();
    selected.check_compatible().unwrap();
    assert_eq!(selected.files.len(), 16);
    let natives: Vec<_> = selected
        .files
        .iter()
        .filter(|lib| lib.file.path.ends_with("-natives-linux-arm64.jar"))
        .collect();
    assert_eq!(natives.len(), 8);
    assert!(natives
        .iter()
        .all(|lib| !lib.native && lib.file.sha1.is_some() && lib.file.size.is_some()));
    assert!(natives
        .iter()
        .any(|lib| lib.file.path.contains("lwjgl-freetype/")));
    let x64 = platform("linux", "x64").libraries(&version).unwrap();
    x64.check_compatible().unwrap();
    assert_eq!(x64.files.len(), 16);
    assert_eq!(
        x64.files
            .iter()
            .filter(|lib| lib.file.path.ends_with("-natives-linux.jar"))
            .count(),
        8
    );
    for field in ["sha1", "url", "path"] {
        for native in [false, true] {
            let mut modified = version.clone();
            let entry = modified["libraries"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .find(|lib| {
                    lib["name"]
                        == if native {
                            "org.lwjgl:lwjgl-freetype:3.3.3:natives-linux"
                        } else {
                            "org.lwjgl:lwjgl-freetype:3.3.3"
                        }
                })
                .unwrap();
            entry["downloads"]["artifact"][field] = json!("modified");
            assert!(
                arm.libraries(&modified)
                    .unwrap()
                    .check_compatible()
                    .is_err(),
                "{field}, native={native}"
            );
        }
    }
}

#[test]
fn mojang_patched_freetype_selects_only_the_native_for_the_mac_jvm() {
    let mut version = json!({"libraries": [
        {"name": "org.lwjgl:lwjgl-freetype:3.3.3"},
        {"name": "org.lwjgl:lwjgl-freetype:3.3.3:natives-macos-arm64", "rules": [{"action":"allow","os":{"name":"osx"}}]},
        {"name": "org.lwjgl:lwjgl-freetype:3.3.3:natives-macos-patch", "rules": [{"action":"allow","os":{"name":"osx"}}]}
    ]});
    for _ in 0..2 {
        for (arch, classifier) in [
            ("x64", "natives-macos-patch"),
            ("arm64", "natives-macos-arm64"),
        ] {
            let libs = platform("osx", arch).libraries(&version).unwrap();
            libs.check_compatible().unwrap();
            assert_eq!(libs.files.len(), 2);
            assert!(libs
                .files
                .iter()
                .any(|lib| lib.file.path.ends_with("/lwjgl-freetype-3.3.3.jar")));
            assert!(libs
                .files
                .iter()
                .any(|lib| lib.file.path.ends_with(&format!("-{classifier}.jar"))));
        }
        version["libraries"].as_array_mut().unwrap().reverse();
    }
}

#[test]
fn legacy_classifiers_use_jvm_bitness_and_declared_architecture_variants() {
    let choices = json!({"natives-linux":{}, "natives-linux-arm64":{}});
    let arm = platform("linux", "arm64");
    assert_eq!(
        arm.legacy_classifier("natives-linux", &choices).unwrap(),
        "natives-linux-arm64"
    );
    let windows = platform("windows", "x86");
    assert_eq!(
        windows
            .legacy_classifier("natives-windows-${arch}", &Value::Null)
            .unwrap(),
        "natives-windows-32"
    );
    assert_eq!(
        platform("windows", "x64")
            .legacy_classifier("natives-windows-${arch}", &Value::Null)
            .unwrap(),
        "natives-windows-64"
    );
}

#[test]
fn split_legacy_descriptors_preserve_both_files_and_report_rule_only_mismatches() {
    let version = json!({"libraries":[
        {"name":"org.lwjgl:lwjgl-glfw:3","downloads":{"artifact":{"path":"glfw.jar","url":"local"}}},
        {"name":"org.lwjgl:lwjgl-glfw:3","rules":[{"action":"allow","os":{"name":"osx","arch":"x86_64"}}],
         "natives":{"osx":"natives-osx"},"downloads":{"classifiers":{"natives-osx":{"path":"mac.jar","url":"local"}}}}
    ],"mainClass":"Game","minecraftArguments":"--demo"});
    let x64 = platform("osx", "x64").libraries(&version).unwrap();
    assert!(x64.check_compatible().is_ok());
    assert_eq!(x64.files.len(), 2);
    assert_eq!(x64.files[0].file.path, "libraries/glfw.jar");
    assert!(x64.files[1].native);
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    fs::create_dir(root.join("libraries")).unwrap();
    fs::write(root.join("libraries/glfw.jar"), []).unwrap();
    fs::create_dir_all(root.join("versions/demo")).unwrap();
    fs::write(root.join("versions/demo/demo.jar"), []).unwrap();
    let args = build_for(
        root,
        "demo",
        &version,
        &Settings::default(),
        &identity(),
        512,
        &x64,
    )
    .unwrap();
    assert_eq!(
        args.iter().filter(|a| *a == "-XstartOnFirstThread").count(),
        1
    );
    let missing = platform("osx", "arm64").libraries(&version).unwrap();
    assert!(missing
        .check_compatible()
        .unwrap_err()
        .to_string()
        .contains("org.lwjgl:lwjgl-glfw"));
}

#[test]
fn legacy_glfw_with_only_an_incompatible_binary_fails_before_launch() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    fs::create_dir(root.join("libraries")).unwrap();
    let mut zip = zip::ZipWriter::new(fs::File::create(root.join("libraries/glfw.jar")).unwrap());
    zip.start_file("libglfw.so", zip::write::SimpleFileOptions::default())
        .unwrap();
    zip.write_all(&elf(62)).unwrap();
    zip.finish().unwrap();
    let mut version = json!({"libraries":[{"name":"org.lwjgl:lwjgl-glfw:3.2.2",
        "natives":{"linux":"natives-linux"},"downloads":{"classifiers":{
            "natives-linux":{"path":"glfw.jar","url":"local"}}}}]});
    let arm = platform("linux", "arm64");
    let libs = arm.libraries(&version).unwrap();
    assert!(libs.extract(root, "demo").is_ok());
    let error = libs
        .extract_for_launch(root, "demo")
        .unwrap_err()
        .to_string();
    assert!(error.contains("glfw.jar") && error.contains("arm64"));
    let x64 = platform("linux", "x64").libraries(&version).unwrap();
    assert!(x64
        .extract_for_launch(root, "demo")
        .unwrap()
        .join("libglfw.so")
        .is_file());
    version["libraries"][0]["name"] = json!("example:optional:1");
    assert!(arm
        .libraries(&version)
        .unwrap()
        .extract_for_launch(root, "demo")
        .is_ok());
}

#[test]
fn legacy_mixed_elf_archive_and_universal_macho_are_checked_before_launch() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let version = json!({"libraries":[{"name":"org.lwjgl.lwjgl:lwjgl-platform:2",
        "natives":{"linux":"natives-linux"},"downloads":{"classifiers":{"natives-linux":{"path":"test.jar","url":"local"}}},
        "extract":{"exclude":["private/"]}}]});
    fs::create_dir(root.join("libraries")).unwrap();
    let mut zip = zip::ZipWriter::new(fs::File::create(root.join("libraries/test.jar")).unwrap());
    for (path, bytes) in [
        ("liblwjgl.so", elf(3)),
        ("liblwjgl64.so", elf(62)),
        ("private/skip", vec![]),
        ("META-INF/skip", vec![]),
    ] {
        zip.start_file(path, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&bytes).unwrap();
    }
    zip.finish().unwrap();
    for (arch, name) in [("x64", "liblwjgl64.so"), ("x86", "liblwjgl.so")] {
        let libs = platform("linux", arch).libraries(&version).unwrap();
        let cache = libs.extract_for_launch(root, "demo").unwrap();
        assert!(cache.join(name).is_file());
        assert_eq!(fs::read_dir(cache).unwrap().count(), 1);
    }
    let libs = platform("linux", "arm64").libraries(&version).unwrap();
    assert!(libs.extract(root, "demo").is_ok());
    let error = libs
        .extract_for_launch(root, "demo")
        .unwrap_err()
        .to_string();
    assert!(error.contains("arm64") && error.contains("test.jar"));
    // Fat Mach-O headers contain a table of CPU types, in either byte order.
    let mut fat = vec![0; 48];
    fat[..8].copy_from_slice(&[0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2]);
    fat[8..12].copy_from_slice(&0x01000007u32.to_be_bytes());
    fat[28..32].copy_from_slice(&0x0100000cu32.to_be_bytes());
    for (arch, yes) in [("x64", true), ("arm64", true), ("x86", false)] {
        assert_eq!(
            platform("osx", arch).binary_matches("liblwjgl.dylib", &fat),
            Some(yes)
        );
    }
    assert_eq!(
        platform("osx", "arm64").binary_matches("liblwjgl.dylib", &fat[..12]),
        None
    );
}
