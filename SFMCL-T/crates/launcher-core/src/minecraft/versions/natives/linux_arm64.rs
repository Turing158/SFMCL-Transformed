use super::Library;
use crate::downloads::DownloadSpec;
use serde_json::Value;

struct Module {
    name: &'static str,
    java_sha1: &'static str,
    mojang_linux_sha1: &'static str,
    arm64_sha1: &'static str,
    arm64_size: u64,
}

const MOJANG: &str = "https://libraries.minecraft.net/";
const MAVEN: &str = "https://repo.maven.apache.org/maven2/";

// Mojang's 1.20.1 and 1.21.1 manifests omit these classifiers. The Java binding and
// Linux JAR hashes pin the Mojang entries; the replacements come from LWJGL.
const MODULES_3_3_1: &[Module] = &[
    Module {
        name: "lwjgl",
        java_sha1: "ae58664f88e18a9bb2c77b063833ca7aaec484cb",
        mojang_linux_sha1: "1de885aba434f934201b99f2f1afb142036ac189",
        arm64_sha1: "b597401014acb7196c76d97e15a6288f54f1f692",
        arm64_size: 86308,
    },
    Module {
        name: "lwjgl-glfw",
        java_sha1: "cbac1b8d30cb4795149c1ef540f912671a8616d0",
        mojang_linux_sha1: "81716978214ecbda15050ca394b06ef61501a49e",
        arm64_sha1: "513eb39b866d0fe131a18d5c517087805433b029",
        arm64_size: 112350,
    },
    Module {
        name: "lwjgl-jemalloc",
        java_sha1: "a817bcf213db49f710603677457567c37d53e103",
        mojang_linux_sha1: "33dbb017b6ed6b25f993ad9d56741a49e7937718",
        arm64_sha1: "c6606e57db075ad218a2e78d2416c159a53b6a0c",
        arm64_size: 157996,
    },
    Module {
        name: "lwjgl-openal",
        java_sha1: "2623a6b8ae1dfcd880738656a9f0243d2e6840bd",
        mojang_linux_sha1: "f906b6439f6daa66001182ea7727e3467a93681b",
        arm64_sha1: "cf4e303257e82981b8b2e31bba3d7f8f7b8f42b2",
        arm64_size: 470743,
    },
    Module {
        name: "lwjgl-opengl",
        java_sha1: "831a5533a21a5f4f81bbc51bb13e9899319b5411",
        mojang_linux_sha1: "ab9ab6fde3743e3550fa5d46d785ecb45b047d99",
        arm64_sha1: "1c528fb258a6e63e8fceb4482d8db0f3af10a634",
        arm64_size: 57908,
    },
    Module {
        name: "lwjgl-stb",
        java_sha1: "b119297cf8ed01f247abe8685857f8e7fcf5980f",
        mojang_linux_sha1: "3ee7aec8686e52867677110415566a5342a80230",
        arm64_sha1: "8e8348a1813aad7f30aaf75ea197151ebb7beba9",
        arm64_size: 205491,
    },
    Module {
        name: "lwjgl-tinyfd",
        java_sha1: "0ff1914111ef2e3e0110ef2dabc8d8cdaad82347",
        mojang_linux_sha1: "a35110b9471bea8cde826ab297550ee8c22f5035",
        arm64_sha1: "964f628b7a82fd909def086c0dd9a4b84bb259ae",
        arm64_size: 42654,
    },
];

const MODULES_3_3_3: &[Module] = &[
    Module {
        name: "lwjgl-freetype",
        java_sha1: "a0db6c84a8becc8ca05f9dbfa985edc348a824c7",
        mojang_linux_sha1: "149070a5480900347071b7074779531f25a6e3dc",
        arm64_sha1: "498965aac06c4a0d42df1fbef6bacd05bde7f974",
        arm64_size: 1093516,
    },
    Module {
        name: "lwjgl-glfw",
        java_sha1: "efa1eb78c5ccd840e9f329717109b5e892d72f8e",
        mojang_linux_sha1: "a03684c5e4b1b1dbbe0d29dbbdc27b985b6840f2",
        arm64_sha1: "492a0f11f85b85899a6568f07511160c1b87cd38",
        arm64_size: 122159,
    },
    Module {
        name: "lwjgl-jemalloc",
        java_sha1: "b543467b7ff3c6920539a88ee602d34098628be5",
        mojang_linux_sha1: "4f86728bf449b1dd61251c4e0ac01df1389cb51e",
        arm64_sha1: "eff8b86798191192fe2cba2dc2776109f30c239d",
        arm64_size: 209315,
    },
    Module {
        name: "lwjgl-openal",
        java_sha1: "daada81ceb5fc0c291fbfdd4433cb8d9423577f2",
        mojang_linux_sha1: "3037360cc4595079bea240af250b6d1a527e0905",
        arm64_sha1: "ad8f302118a65bb8d615f8a2a680db58fb8f835e",
        arm64_size: 592963,
    },
    Module {
        name: "lwjgl-opengl",
        java_sha1: "02f6b0147078396a58979125a4c947664e98293a",
        mojang_linux_sha1: "62c70a4b00ca5391882b0f4b787c1588d24f1c86",
        arm64_sha1: "2096f6b94b2d68745d858fbfe53aacf5f0c8074c",
        arm64_size: 58625,
    },
    Module {
        name: "lwjgl-stb",
        java_sha1: "25dd6161988d7e65f71d5065c99902402ee32746",
        mojang_linux_sha1: "fd1271ccd9d85eff2fa31f3fd543e02ccfaf5041",
        arm64_sha1: "ddc177afc2be1ee8d93684b11363b80589a13fe1",
        arm64_size: 207418,
    },
    Module {
        name: "lwjgl-tinyfd",
        java_sha1: "82d755ca94b102e9ca77283b9e2dc46d1b15fbe5",
        mojang_linux_sha1: "d8d58daa0c3e5fd906fee96f5fddbcbc07cc308b",
        arm64_sha1: "2823a8c955c758d0954d282888075019ef99cec7",
        arm64_size: 43864,
    },
    Module {
        name: "lwjgl",
        java_sha1: "29589b5f87ed335a6c7e7ee6a5775f81f97ecb84",
        mojang_linux_sha1: "1713758e3660ba66e1e954396fd18126038b33c0",
        arm64_sha1: "f35d8b6ffe1ac1e3a5eb1d4e33de80f044ad5fd8",
        arm64_size: 91294,
    },
];

pub(crate) fn library(native: &Value, binding: &Value) -> Option<Library> {
    let coordinates = binding["name"].as_str()?;
    let (module, version) = coordinates.strip_prefix("org.lwjgl:")?.split_once(':')?;
    if native["name"] != format!("{coordinates}:natives-linux") {
        return None;
    }
    let modules = match version {
        "3.3.1" => MODULES_3_3_1,
        "3.3.3" => MODULES_3_3_3,
        _ => return None,
    };
    let entry = modules.iter().find(|entry| entry.name == module)?;
    let base = format!("org/lwjgl/{module}/{version}/{module}-{version}");
    if !mojang_artifact(binding, &format!("{base}.jar"), entry.java_sha1)
        || !mojang_artifact(
            native,
            &format!("{base}-natives-linux.jar"),
            entry.mojang_linux_sha1,
        )
    {
        return None;
    }
    let path = format!("{base}-natives-linux-arm64.jar");
    Some(Library {
        file: DownloadSpec {
            url: format!("{MAVEN}{path}"),
            path: format!("libraries/{path}"),
            size: Some(entry.arm64_size),
            sha1: Some(entry.arm64_sha1.into()),
            sha256: None,
            sha512: None,
        },
        native: false,
        excludes: vec![],
    })
}

fn mojang_artifact(library: &Value, path: &str, sha1: &str) -> bool {
    let artifact = &library["downloads"]["artifact"];
    artifact["path"] == path
        && artifact["sha1"] == sha1
        && artifact["url"] == format!("{MOJANG}{path}")
}
