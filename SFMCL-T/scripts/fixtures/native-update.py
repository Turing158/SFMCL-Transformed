"""Prepare an older launcher in a disposable checkout and a loopback release feed."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys


work = Path(sys.argv[1]).resolve(strict=True)
if work.parent != Path(os.environ["RUNNER_TEMP"]).resolve() or not work.name.startswith("sfmcl-update."):
    raise ValueError("Expected the disposable update directory")
project = work / "source/SFMCL-T"
feed = work / "feed"
feed.mkdir()
profile = work / "profile"
profile.mkdir()
version = os.environ["VERSION"]
package = Path(os.environ["PACKAGE"])
digest = hashlib.sha256(package.read_bytes()).hexdigest()
if digest != os.environ["DIGEST"].lower():
    raise ValueError("Candidate package digest changed")
old = "0.0.0"
if version == old:
    raise ValueError("The candidate must be newer than the fixture")
api = "http://127.0.0.1:18767"


def replace_once(file, before, after):
    destination = project / file
    contents = destination.read_text()
    if contents.count(before) != 1:
        raise ValueError(f"Expected exactly one fixture substitution in {file}")
    destination.write_text(contents.replace(before, after))


replace_once("Cargo.toml", f'version = "{version}"', f'version = "{old}"')
for crate in ["sfmcl-t", "sfmcl-t-core"]:
    replace_once("Cargo.lock", f'name = "{crate}"\nversion = "{version}"',
                 f'name = "{crate}"\nversion = "{old}"')
replace_once("src-tauri/tauri.conf.json", f'"version": "{version}"', f'"version": "{old}"')
# Only the disposable old build contacts the fixture. Its release selection,
# GitHub asset validation, digest checks and platform installer run normally.
replace_once("crates/launcher-core/src/updates.rs",
             "https://api.github.com/repos/Turing158/SFMCL-Transformed/releases?per_page=1",
             api + "/releases")
replace_once("src-tauri/src/launcher_update.rs", "url: asset.browser_download_url,",
             f'url: format!("{api}/{{}}", asset.name),')
shutil.copyfile(package, feed / package.name)
url = "https://github.com/Turing158/SFMCL-Transformed/releases"
(feed / "releases").write_text(json.dumps([{
    "tag_name": f"v{version}", "html_url": f"{url}/tag/v{version}",
    "assets": [{"name": package.name, "browser_download_url": f"{url}/download/v{version}/{package.name}",
                "size": package.stat().st_size, "digest": f"sha256:{digest}"}],
}]))
(profile / "settings.json").write_text(json.dumps({
    "onboardingVersion": 1, "autoUpdate": True, "theme": "dark",
}))
