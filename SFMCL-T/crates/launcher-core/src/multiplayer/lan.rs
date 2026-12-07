use crate::{
    config::Settings,
    jobs::{JobSnapshot, Jobs},
};
use anyhow::Result;
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedLanPort {
    launch_id: String,
    port: u16,
}

pub(crate) fn lan_port_from_log(line: &str) -> Option<u16> {
    // The launcher log can contain raw Log4j XML as well as console text.
    let message = if let Some((_, cdata)) = line.split_once("<log4j:Message><![CDATA[") {
        cdata.split_once("]]></log4j:Message>")?.0
    } else {
        line.rsplit_once("]: ").map_or(line, |(_, message)| message)
    };
    let message = message
        .trim()
        .trim_end_matches("\x1b[m")
        .trim_end_matches("\x1b[0m")
        .trim_end();
    let port = message
        .strip_prefix("Published LAN server on port ")
        .or_else(|| message.strip_prefix("Started serving on "))
        .or_else(|| message.strip_prefix("Started on "))?;
    port.parse::<u16>().ok().filter(|&port| port != 0)
}

fn selected(job: &JobSnapshot, settings: &Settings, launch_id: Option<&str>) -> bool {
    if let Some(id) = launch_id {
        return job.id == id;
    }
    job.launch.as_ref().is_some_and(|launch| {
        launch.directory == settings.active_dir && launch.version_id == settings.active_version
    })
}

fn advertised_port(job: &JobSnapshot) -> Option<u16> {
    // A host started by an older launcher may still have the announcement in its log.
    job.lan_port.or_else(|| {
        job.log
            .iter()
            .rev()
            .find_map(|line| lan_port_from_log(line))
    })
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(super) async fn owned_launch_port(jobs: &Jobs, data: &Path, id: &str) -> Option<u16> {
    let job = jobs
        .running_launches()
        .into_iter()
        .find(|job| job.id == id)?;
    let port = advertised_port(&job)?;
    let game = crate::minecraft::detached::live_game(data, id)?;
    #[cfg(target_os = "linux")]
    let owned = super::local_tcp::game_listens_on(game.pid, port).unwrap_or(false);
    #[cfg(target_os = "macos")]
    let owned = super::local_tcp::game_listens_on(game.pid, port)
        .await
        .unwrap_or(false);
    (owned && game.alive()).then_some(port)
}

pub async fn detect_lan_port(
    jobs: &Jobs,
    _data: &Path,
    settings: &Settings,
    launch_id: Option<&str>,
) -> Result<Option<DetectedLanPort>> {
    let candidates = jobs.running_launches().into_iter().rev();
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    let Some((job, game)) = candidates
        .filter_map(|job| {
            let game = crate::minecraft::detached::live_game(_data, &job.id)?;
            Some((job, game))
        })
        .max_by_key(|(job, game)| (selected(job, settings, launch_id), game.created))
    else {
        return Ok(None);
    };
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    let Some(job) =
        candidates.max_by_key(|job| (selected(job, settings, launch_id), job.created_at))
    else {
        return Ok(None);
    };
    let Some(port) = advertised_port(&job) else {
        return Ok(None);
    };
    #[cfg(windows)]
    let open = super::local_tcp::game_listens_on(game.pid, port)? && game.alive();
    #[cfg(target_os = "linux")]
    let open = super::local_tcp::game_listens_on(game.pid, port).unwrap_or(false) && game.alive();
    #[cfg(target_os = "macos")]
    let open = super::local_tcp::game_listens_on(game.pid, port)
        .await
        .unwrap_or(false)
        && game.alive();
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    let open = super::check_local_port(super::PortCheckRequest { port })
        .await?
        .reachable;
    Ok(open.then_some(DetectedLanPort {
        launch_id: job.id,
        port,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_lan_announcements_in_vanilla_and_loader_logs() {
        for (line, port) in [
            ("[16:00:00] [Client thread/INFO]: Started on 34819", 34819),
            (
                "[16:00:00] [Render thread/INFO] [minecraft/IntegratedServer]: Started serving on 57413\x1b[m",
                57413,
            ),
            ("Started serving on 25565", 25565),
            (
                "    <log4j:Message><![CDATA[Published LAN server on port 3071]]></log4j:Message>",
                3071,
            ),
            ("[16:00:00] [Render thread/INFO]: Published LAN server on port 40001", 40001),
        ] {
            assert_eq!(lan_port_from_log(line), Some(port));
        }
        for line in [
            "[16:00:00] [Server thread/INFO]: Starting Minecraft server on *:25565",
            "[16:00:00] [Render thread/INFO]: [CHAT] Local game hosted on port 34819",
            "    <log4j:Message><![CDATA[[System] [CHAT] Published LAN server on port 3071]]></log4j:Message>",
            "    <log4j:Message><![CDATA[Published LAN server on port 3071",
            "Started serving on 0",
            "Started serving on 65536",
        ] {
            assert_eq!(lan_port_from_log(line), None);
        }
    }
}
