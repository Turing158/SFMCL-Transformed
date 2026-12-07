//! GTK's URI-list target includes both files and authlib-injector links. Wry
//! treats every URI as a file and can lose the drop between leave and drop.
//! Handle URI transfers here, retaining WebKit's HTML handling for plain text.
use gtk::{gdk, prelude::*};
use std::{cell::RefCell, path::PathBuf, rc::Rc};
use tauri::{Emitter, EventTarget};

const MAX_BYTES: i32 = 32768;

#[derive(Clone, Debug, PartialEq)]
enum Payload {
    Files(Vec<PathBuf>),
    Card(String),
}

fn uri_payload(bytes: &[u8]) -> Option<Payload> {
    if bytes.is_empty() || bytes.len() > MAX_BYTES as usize {
        return None;
    }
    let text = std::str::from_utf8(bytes).ok()?;
    let entries: Vec<_> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .collect();
    if entries.is_empty() {
        return None;
    }
    const CARD: &str = "authlib-injector:yggdrasil-server:";
    if entries.iter().all(|line| {
        line.get(..CARD.len())
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(CARD))
    }) {
        // Keep percent-encoding intact. The shared frontend parser validates
        // server URLs, credentials, length and multiple distinct cards.
        return Some(Payload::Card(entries.join("\n")));
    }
    let paths = entries
        .iter()
        .map(|entry| {
            let uri = tauri::Url::parse(entry).ok()?;
            if uri.scheme() != "file" || uri.query().is_some() || uri.fragment().is_some() {
                return None;
            }
            let path = uri.to_file_path().ok()?;
            (path.is_absolute() && !path.as_os_str().as_encoded_bytes().contains(&0))
                .then_some(path)
        })
        .collect::<Option<Vec<_>>>()?;
    Some(Payload::Files(paths))
}

struct Transfer {
    context: gdk::DragContext,
    payload: Option<Payload>,
    position: (i32, i32),
    inside: bool,
    hovered: bool,
    drop_time: Option<u32>,
    finished: bool,
}

impl Transfer {
    fn new(context: &gdk::DragContext, position: (i32, i32)) -> Self {
        Self {
            context: context.clone(),
            payload: None,
            position,
            inside: true,
            hovered: false,
            drop_time: None,
            finished: false,
        }
    }
}

fn emit(window: &tauri::WebviewWindow, phase: &str, payload: &Payload, position: (i32, i32)) {
    let (event, data) = match payload {
        Payload::Card(text) => {
            if phase == "over" {
                return;
            }
            (
                "yggdrasil-card-drop".to_string(),
                serde_json::json!({"phase": phase, "text": if phase == "drop" { text } else { "" }}),
            )
        }
        Payload::Files(paths) => (
            format!("tauri://drag-{phase}"),
            serde_json::json!({"paths": paths, "position": {"x": position.0, "y": position.1}}),
        ),
    };
    if let Err(error) = window.emit_to(
        EventTarget::Webview {
            label: window.label().into(),
        },
        &event,
        data,
    ) {
        eprintln!("Cannot deliver window drag event: {error}");
    }
}

fn uri_target(context: &gdk::DragContext) -> Option<gdk::Atom> {
    context
        .list_targets()
        .into_iter()
        .find(|target| target.name().as_str() == "text/uri-list")
}

pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let owner = window.clone();
    window.with_webview(move |platform| {
        let webview = platform.inner();
        let state: Rc<RefCell<Option<Transfer>>> = Rc::default();

        let current = state.clone();
        let window = owner.clone();
        webview.connect_drag_motion(move |widget, context, x, y, time| {
            let Some(target) = uri_target(context) else {
                return false;
            };
            let position = (x * widget.scale_factor(), y * widget.scale_factor());
            let mut state = current.borrow_mut();
            // Wayland can reuse a GdkDragContext for the next data offer.
            // A completed drop or a fresh entry after leaving must read the
            // current offer again, even when the context pointer is unchanged.
            // Leave-before-drop still retains its payload until the drop.
            let request = state
                .as_ref()
                .is_none_or(|s| s.context != *context || s.finished || !s.inside);
            if request {
                *state = Some(Transfer::new(context, position));
            }
            let transfer = state.as_mut().unwrap();
            transfer.position = position;
            transfer.inside = true;
            let accepted =
                transfer.payload.is_some() && context.actions().contains(gdk::DragAction::COPY);
            if let Some(payload) = &transfer.payload {
                emit(
                    &window,
                    if transfer.hovered { "over" } else { "enter" },
                    payload,
                    position,
                );
                transfer.hovered = true;
            }
            drop(state);
            context.drag_status(
                if accepted {
                    gdk::DragAction::COPY
                } else {
                    gdk::DragAction::empty()
                },
                time,
            );
            if request {
                widget.drag_get_data(context, &target, time);
            }
            true
        });

        let current = state.clone();
        let window = owner.clone();
        webview.connect_drag_data_received(move |widget, context, _, _, data, _, time| {
            if data.target().name().as_str() != "text/uri-list" {
                return;
            }
            // This transfer is handled entirely here, including rejected URLs.
            widget.stop_signal_emission_by_name("drag-data-received");
            let mut state = current.borrow_mut();
            let Some(transfer) = state
                .as_mut()
                .filter(|s| s.context == *context && !s.finished)
            else {
                return;
            };
            transfer.payload = if (1..=MAX_BYTES).contains(&data.length())
                && context.actions().contains(gdk::DragAction::COPY)
            {
                uri_payload(&data.data())
            } else {
                None
            };
            let accepted = transfer.payload.is_some();
            let drop_time = transfer.drop_time.take();
            if let Some(payload) = &transfer.payload {
                if drop_time.is_some() || (transfer.inside && !transfer.hovered) {
                    emit(
                        &window,
                        if drop_time.is_some() { "drop" } else { "enter" },
                        payload,
                        transfer.position,
                    );
                    transfer.hovered = drop_time.is_none();
                }
            }
            transfer.finished = drop_time.is_some();
            let inside = transfer.inside;
            drop(state);
            if let Some(time) = drop_time {
                context.drag_finish(accepted, false, time);
            } else if inside {
                context.drag_status(
                    if accepted {
                        gdk::DragAction::COPY
                    } else {
                        gdk::DragAction::empty()
                    },
                    time,
                );
            }
        });

        let current = state.clone();
        let window = owner.clone();
        webview.connect_drag_drop(move |widget, context, x, y, time| {
            let Some(target) = uri_target(context) else {
                return false;
            };
            let position = (x * widget.scale_factor(), y * widget.scale_factor());
            let mut state = current.borrow_mut();
            if state.as_ref().is_none_or(|s| s.context != *context) {
                *state = Some(Transfer::new(context, position));
            }
            let transfer = state.as_mut().unwrap();
            if transfer.finished {
                drop(state);
                context.drag_finish(false, false, time);
                return true;
            }
            transfer.position = position;
            if let Some(payload) = &transfer.payload {
                emit(&window, "drop", payload, position);
                transfer.finished = true;
                transfer.hovered = false;
                drop(state);
                context.drag_finish(true, false, time);
            } else {
                transfer.drop_time = Some(time);
                drop(state);
                widget.drag_get_data(context, &target, time);
            }
            true
        });

        webview.connect_drag_leave(move |_, context, _| {
            let mut state = state.borrow_mut();
            if let Some(transfer) = state.as_mut().filter(|s| s.context == *context) {
                transfer.inside = false;
                if transfer.hovered {
                    if let Some(payload) = &transfer.payload {
                        emit(&owner, "leave", payload, transfer.position);
                    }
                    transfer.hovered = false;
                }
                // GTK emits leave before drop. Retain the payload for this
                // exact context until drop or the next distinct transfer.
            }
        });
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uri_lists_keep_cards_encoded_and_decode_only_local_file_paths() {
        let card = "authlib-injector:yggdrasil-server:https%3A%2F%2Fskin.example%2Fapi";
        assert_eq!(
            uri_payload(format!("# link\r\n{card}\r\n").as_bytes()),
            Some(Payload::Card(card.into()))
        );
        assert_eq!(
            uri_payload(b"file:///tmp/%E4%B8%AD%E6%96%87%20pack.mrpack\r\n"),
            Some(Payload::Files(vec![PathBuf::from("/tmp/中文 pack.mrpack")]))
        );
        for value in [
            "https://example.com/pack.mrpack",
            "file://remote/tmp/a",
            "file:///tmp/a?x=1",
            "file:///tmp/%00a",
            "# empty",
            "file:///tmp/a\nauthlib-injector:yggdrasil-server:invalid",
        ] {
            assert_eq!(uri_payload(value.as_bytes()), None, "{value}");
        }
        assert_eq!(uri_payload(&[0xff]), None);
        assert_eq!(uri_payload(&vec![b'a'; MAX_BYTES as usize + 1]), None);
    }
}
