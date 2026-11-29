use flate2::{write::GzEncoder, Compression};
use std::{env, fs::File, io, path::PathBuf};

fn main() -> io::Result<()> {
    const MOD_CATALOG: &str = "resources/hmcl/mod.csv";
    println!("cargo:rerun-if-changed={MOD_CATALOG}");
    println!("cargo:rerun-if-changed=build.rs");
    let output = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo sets OUT_DIR"));
    let mut catalog = File::open(MOD_CATALOG)?;
    let mut resource = GzEncoder::new(
        File::create(output.join("hmcl-mod.csv.gz"))?,
        Compression::default(),
    );
    io::copy(&mut catalog, &mut resource)?;
    resource.finish()?;

    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        // Windows treats unmanifested x86 executables with "install" in their
        // names as installers. Integration tests must run as the current user.
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-tests=/MANIFESTUAC:level='asInvoker' uiAccess='false'");
    }
    Ok(())
}
