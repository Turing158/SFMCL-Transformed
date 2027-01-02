use super::*;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    sync::mpsc,
};

#[test]
fn room_name_cannot_inject_lan_fields() {
    let name = entry_name("  世界[/MOTD][AD]123[/AD]\n  ");
    assert_eq!(name, "SFMCL 联机 · 世界［/MOTD］［AD］123［/AD］");
    assert!(!name.contains(['[', ']', '\n']));
    assert_eq!(
        entry_name(&"界".repeat(100)).chars().count(),
        entry_name("").chars().count() + 48
    );
}

#[test]
fn only_machine_local_clients_are_allowed() {
    let local = "192.0.2.10:30000".parse().unwrap();
    for peer in ["127.0.0.1:40000", "192.0.2.10:40000"] {
        assert!(local_client(peer.parse().unwrap(), local));
    }
    for peer in ["192.0.2.11:40000", "198.51.100.1:40000", "0.0.0.0:40000"] {
        assert!(!local_client(peer.parse().unwrap(), local));
    }
}

#[tokio::test]
async fn announcements_stay_on_the_machine_and_target_only_loopback() {
    let endpoint = Endpoint::bind("127.0.0.1:25565".parse().unwrap(), "世界")
        .await
        .unwrap();
    assert_eq!(endpoint.sender.multicast_ttl_v4().unwrap(), 0);
    assert!(endpoint.sender.multicast_loop_v4().unwrap());
    let port = endpoint.listener.local_addr().unwrap().port();
    assert_eq!(
        String::from_utf8(endpoint.message).unwrap(),
        format!("[MOTD]SFMCL 联机 · 世界[/MOTD][AD]{port}[/AD]")
    );
    for address in ["192.0.2.1:25565", "0.0.0.0:25565", "127.0.0.1:0"] {
        assert!(Endpoint::bind(address.parse().unwrap(), "Room")
            .await
            .is_err());
    }
}

async fn published(receiver: &mut mpsc::UnboundedReceiver<Option<String>>, ready: bool) {
    time::timeout(Duration::from_secs(5), async {
        loop {
            if receiver.recv().await.expect("discovery exited").is_some() == ready {
                break;
            }
        }
    })
    .await
    .expect("discovery did not publish availability");
}

#[tokio::test]
async fn proxy_preserves_bidirectional_data_and_half_close() {
    let world = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let endpoint = Endpoint::bind(world.local_addr().unwrap(), "Room")
        .await
        .unwrap();
    let address = (
        Ipv4Addr::LOCALHOST,
        endpoint.listener.local_addr().unwrap().port(),
    );
    let (availability, mut receiver) = watch::channel(true);
    let cancel = CancellationToken::new();
    let stopped = cancel.clone();
    let (events, mut received) = mpsc::unbounded_channel();
    let serving = tokio::spawn(async move {
        endpoint
            .serve(&mut receiver, &stopped, &mut |name| {
                let _ = events.send(name);
            })
            .await
            .unwrap();
    });
    published(&mut received, true).await;
    let upstream = tokio::spawn(async move {
        let (mut stream, _) = world.accept().await.unwrap();
        let mut request = Vec::new();
        stream.read_to_end(&mut request).await.unwrap();
        assert_eq!(request, b"game request");
        stream.write_all(b"game response").await.unwrap();
    });
    time::timeout(Duration::from_secs(5), async {
        let mut client = TcpStream::connect(address).await.unwrap();
        client.write_all(b"game request").await.unwrap();
        client.shutdown().await.unwrap();
        let mut response = Vec::new();
        client.read_to_end(&mut response).await.unwrap();
        assert_eq!(response, b"game response");
        upstream.await.unwrap();
    })
    .await
    .unwrap();
    cancel.cancel();
    time::timeout(Duration::from_secs(2), serving)
        .await
        .unwrap()
        .unwrap();
    assert!(TcpStream::connect(address).await.is_err());
    drop(availability);
}

#[tokio::test]
async fn world_closure_stops_connections_and_reconnect_reuses_the_entry() {
    let world = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let endpoint = Endpoint::bind(world.local_addr().unwrap(), "Room")
        .await
        .unwrap();
    let address = (
        Ipv4Addr::LOCALHOST,
        endpoint.listener.local_addr().unwrap().port(),
    );
    let (availability, mut receiver) = watch::channel(false);
    let cancel = CancellationToken::new();
    let stopped = cancel.clone();
    let (events, mut received) = mpsc::unbounded_channel();
    let serving = tokio::spawn(async move {
        endpoint
            .serve(&mut receiver, &stopped, &mut |name| {
                let _ = events.send(name);
            })
            .await
            .unwrap();
    });
    let mut unavailable = TcpStream::connect(address).await.unwrap();
    let mut byte = [0];
    assert_eq!(
        time::timeout(Duration::from_secs(2), unavailable.read(&mut byte))
            .await
            .unwrap()
            .unwrap(),
        0
    );
    assert!(time::timeout(Duration::from_millis(100), world.accept())
        .await
        .is_err());
    assert!(received.try_recv().is_err());
    availability.send_replace(true);
    published(&mut received, true).await;
    let mut client = TcpStream::connect(address).await.unwrap();
    let (mut upstream, _) = time::timeout(Duration::from_secs(2), world.accept())
        .await
        .unwrap()
        .unwrap();
    client.write_all(b"A").await.unwrap();
    upstream.read_exact(&mut byte).await.unwrap();
    assert_eq!(&byte, b"A");
    availability.send_replace(false);
    published(&mut received, false).await;
    // A reset is also an acceptable close on Windows.
    assert!(!matches!(
        time::timeout(Duration::from_secs(2), client.read(&mut byte))
            .await
            .unwrap(),
        Ok(1..)
    ));
    availability.send_replace(true);
    published(&mut received, true).await;
    let _reconnected = TcpStream::connect(address).await.unwrap();
    time::timeout(Duration::from_secs(2), world.accept())
        .await
        .unwrap()
        .unwrap();
    cancel.cancel();
    time::timeout(Duration::from_secs(2), serving)
        .await
        .unwrap()
        .unwrap();
    assert!(TcpStream::connect(address).await.is_err());
}

#[tokio::test]
async fn cancellation_and_closed_availability_stop_discovery_promptly() {
    let (available, status) = watch::channel(false);
    let cancel = CancellationToken::new();
    let stopped = cancel.clone();
    let task = tokio::spawn(async move {
        // A bad optional endpoint retries instead of failing the room.
        run(
            "192.0.2.1:25565".parse().unwrap(),
            "Room",
            status,
            &stopped,
            |name| assert!(name.is_none()),
        )
        .await;
    });
    tokio::task::yield_now().await;
    cancel.cancel();
    time::timeout(Duration::from_secs(1), task)
        .await
        .unwrap()
        .unwrap();
    let status = available.subscribe();
    drop(available);
    time::timeout(
        Duration::from_secs(1),
        run(
            "127.0.0.1:25565".parse().unwrap(),
            "Room",
            status,
            &CancellationToken::new(),
            |name| assert!(name.is_none()),
        ),
    )
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a Java 17+ JDK to run the vanilla-style LAN scanner fixture"]
async fn java_multicast_scanners_discover_and_connect_without_an_address() {
    use std::process::Stdio;
    let world = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let room = format!("probe-{}", uuid::Uuid::new_v4().simple());
    let endpoint = Endpoint::bind(world.local_addr().unwrap(), &room)
        .await
        .unwrap();
    let java = std::env::var_os("SFMCL_TEST_LAN_DISCOVERY_JAVA").unwrap_or_else(|| "java".into());
    let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/fixtures/LanDiscoveryProbe.java");
    let mut command = tokio::process::Command::new(java);
    command
        .arg(source)
        .arg(&endpoint.name)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command.spawn().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap()).lines();
    assert_eq!(
        time::timeout(Duration::from_secs(30), output.next_line())
            .await
            .unwrap()
            .unwrap()
            .as_deref(),
        Some("READY")
    );
    let (_available, mut status) = watch::channel(true);
    let cancel = CancellationToken::new();
    let stopped = cancel.clone();
    let serving = tokio::spawn(async move {
        endpoint
            .serve(&mut status, &stopped, &mut |_| {})
            .await
            .unwrap();
    });
    let result = time::timeout(Duration::from_secs(20), async {
        for _ in 0..2 {
            let (mut stream, _) = world.accept().await.unwrap();
            let mut request = [0; 9];
            stream.read_exact(&mut request).await.unwrap();
            assert_eq!(&request, b"discovery");
            stream.write_all(b"connected").await.unwrap();
        }
        while let Some(line) = output.next_line().await.unwrap() {
            println!("{line}");
        }
        assert!(child.wait().await.unwrap().success());
    })
    .await;
    cancel.cancel();
    serving.await.unwrap();
    result.expect("Java did not discover and connect through both shared LAN sockets");
}
