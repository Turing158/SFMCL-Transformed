//! Runs in its own test process so the launcher-wide policy stays isolated.
use sfmcl_t_core::{
    config::ConfigStore,
    downloads::{DownloadManager, DownloadSpec, Status},
    proxy::{self, NetworkProxy, ProxyMode},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

#[tokio::test]
async fn persisted_proxy_applies_to_metadata_and_downloads_on_startup() {
    let scratch = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/tmp/network-proxy-tests");
    std::fs::create_dir_all(&scratch).unwrap();
    let temp = tempfile::tempdir_in(scratch).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let store = ConfigStore::open(temp.path()).unwrap();
    let mut settings = store.get();
    settings.network_proxy = NetworkProxy {
        mode: ProxyMode::Manual,
        port: listener.local_addr().unwrap().port(),
        ..Default::default()
    };
    store.save(settings).unwrap();
    drop(store);
    let store = ConfigStore::open(temp.path()).unwrap();
    proxy::configure(&store.get().network_proxy).unwrap();
    let server = tokio::spawn(async move {
        let mut targets = Vec::new();
        for _ in 0..2 {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut headers = Vec::new();
            while !headers.ends_with(b"\r\n\r\n") {
                headers.push(stream.read_u8().await.unwrap());
                assert!(headers.len() < 16384);
            }
            let headers = String::from_utf8(headers).unwrap();
            targets.push(headers.lines().next().unwrap().to_owned());
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nproxied",
                )
                .await
                .unwrap();
        }
        targets
    });
    let response = sfmcl_t_core::http_client()
        .unwrap()
        .get("http://proxy-test.invalid/metadata")
        .send()
        .await
        .unwrap();
    assert_eq!(response.text().await.unwrap(), "proxied");
    let downloads = DownloadManager::open(&temp.path().join("downloads"), 1).unwrap();
    let id = downloads
        .enqueue(
            "Proxy download".into(),
            temp.path().into(),
            vec![DownloadSpec {
                url: "http://proxy-test.invalid/resource".into(),
                path: "resource.txt".into(),
                size: Some(7),
                sha1: None,
                sha256: None,
                sha512: None,
            }],
        )
        .await
        .unwrap();
    let snapshot = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        downloads.wait(&id, &tokio_util::sync::CancellationToken::new()),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(snapshot.status, Status::Completed, "{:?}", snapshot.error);
    assert_eq!(
        std::fs::read(temp.path().join("resource.txt")).unwrap(),
        b"proxied"
    );
    let targets = server.await.unwrap();
    assert_eq!(
        targets,
        [
            "GET http://proxy-test.invalid/metadata HTTP/1.1",
            "GET http://proxy-test.invalid/resource HTTP/1.1"
        ]
    );
    downloads.pause_all().await.unwrap();
    proxy::configure(&NetworkProxy::default()).unwrap();
}
