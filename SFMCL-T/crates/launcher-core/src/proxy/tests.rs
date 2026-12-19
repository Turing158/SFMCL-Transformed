use super::*;
use base64::Engine;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

fn manual(protocol: ProxyProtocol, port: u16) -> NetworkProxy {
    NetworkProxy {
        mode: ProxyMode::Manual,
        protocol,
        port,
        username: "proxy-user".into(),
        password: "proxy-password".into(),
        ..Default::default()
    }
}

async fn read_headers(stream: &mut TcpStream) -> String {
    let mut bytes = Vec::new();
    while !bytes.ends_with(b"\r\n\r\n") {
        bytes.push(stream.read_u8().await.unwrap());
        assert!(bytes.len() < 16384);
    }
    String::from_utf8(bytes).unwrap()
}

async fn respond(stream: &mut TcpStream) {
    stream
        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nproxied")
        .await
        .unwrap();
}

#[test]
fn old_settings_default_to_system_and_proxy_round_trips() {
    let settings: crate::config::Settings = serde_json::from_str("{}").unwrap();
    assert_eq!(settings.network_proxy, NetworkProxy::default());
    let settings = crate::config::Settings {
        network_proxy: manual(ProxyProtocol::Socks5, 1080),
        ..settings
    };
    let encoded = serde_json::to_value(&settings).unwrap();
    assert_eq!(encoded["networkProxy"]["protocol"], "socks5");
    let decoded: crate::config::Settings = serde_json::from_value(encoded).unwrap();
    assert_eq!(decoded.network_proxy, settings.network_proxy);
    let debug = format!("{:?}", decoded.network_proxy);
    assert!(!debug.contains("proxy-password"));
    assert!(!debug.contains("proxy-user"));
}

#[test]
fn validates_proxy_hosts_ports_and_authentication() {
    for protocol in [
        ProxyProtocol::Http,
        ProxyProtocol::Https,
        ProxyProtocol::Socks5,
    ] {
        for host in [
            "127.0.0.1",
            "proxy.example.com",
            "::1",
            "[::1]",
            " localhost ",
        ] {
            let mut proxy = manual(protocol, 65535);
            proxy.host = host.into();
            proxy.validate().unwrap();
        }
    }
    for host in [
        "",
        "http://localhost",
        "localhost:8080",
        "user@localhost",
        "localhost/path",
        "localhost?x",
        "localhost#x",
        "bad host",
        "[::1]]",
    ] {
        let mut proxy = manual(ProxyProtocol::Http, 7890);
        proxy.host = host.into();
        assert!(proxy.validate().is_err(), "{host}");
    }
    let mut proxy = manual(ProxyProtocol::Http, 0);
    assert!(proxy.validate().is_err());
    proxy.port = 7890;
    proxy.username.clear();
    assert!(proxy.validate().is_err());
    proxy.password.clear();
    proxy.validate().unwrap();
    proxy.password = "\nsecret".into();
    assert!(proxy.validate().is_err());
    proxy.username = "a".repeat(256);
    assert!(proxy.validate().is_err());
    // Disabled manual values must not block saving unrelated launcher settings.
    proxy.mode = ProxyMode::Direct;
    proxy.validate().unwrap();
    proxy.mode = ProxyMode::System;
    proxy.validate().unwrap();
}

#[tokio::test]
async fn http_proxy_routes_unresolvable_destinations_and_authenticates() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = manual(ProxyProtocol::Http, listener.local_addr().unwrap().port());
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let headers = read_headers(&mut stream).await;
        assert!(headers.starts_with("GET http://proxy-test.invalid/resource HTTP/1.1"));
        let auth = base64::engine::general_purpose::STANDARD.encode(b"proxy-user:proxy-password");
        assert!(headers.contains(&format!("proxy-authorization: Basic {auth}")));
        assert!(!headers.to_ascii_lowercase().contains("\r\nauthorization:"));
        respond(&mut stream).await;
    });
    let client = proxy
        .policy()
        .unwrap()
        .apply(ClientBuilder::new())
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap();
    assert_eq!(
        client
            .get("http://proxy-test.invalid/resource")
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap(),
        "proxied"
    );
    server.await.unwrap();
}

#[tokio::test]
async fn http_proxy_tunnels_https_with_proxy_authentication() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = manual(ProxyProtocol::Http, listener.local_addr().unwrap().port());
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let headers = read_headers(&mut stream).await;
        assert!(headers.starts_with("CONNECT proxy-test.invalid:443 HTTP/1.1"));
        assert!(headers
            .to_ascii_lowercase()
            .contains("proxy-authorization: basic "));
        stream
            .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
            .await
            .unwrap();
    });
    let client = proxy
        .policy()
        .unwrap()
        .apply(ClientBuilder::new())
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap();
    assert!(client
        .get("https://proxy-test.invalid/resource")
        .send()
        .await
        .is_err());
    server.await.unwrap();
}

#[tokio::test]
async fn socks5_proxy_authenticates_and_resolves_names_remotely() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = manual(ProxyProtocol::Socks5, listener.local_addr().unwrap().port());
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        assert_eq!(stream.read_u8().await.unwrap(), 5);
        let count = stream.read_u8().await.unwrap();
        let mut methods = vec![0; count as usize];
        stream.read_exact(&mut methods).await.unwrap();
        assert!(methods.contains(&2));
        stream.write_all(&[5, 2]).await.unwrap();
        assert_eq!(stream.read_u8().await.unwrap(), 1);
        for expected in ["proxy-user", "proxy-password"] {
            let length = stream.read_u8().await.unwrap();
            let mut bytes = vec![0; length as usize];
            stream.read_exact(&mut bytes).await.unwrap();
            assert_eq!(bytes, expected.as_bytes());
        }
        stream.write_all(&[1, 0]).await.unwrap();
        let mut prefix = [0; 4];
        stream.read_exact(&mut prefix).await.unwrap();
        assert_eq!(prefix, [5, 1, 0, 3]);
        let length = stream.read_u8().await.unwrap();
        let mut host = vec![0; length as usize];
        stream.read_exact(&mut host).await.unwrap();
        assert_eq!(host, b"proxy-test.invalid");
        assert_eq!(stream.read_u16().await.unwrap(), 80);
        stream
            .write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 80])
            .await
            .unwrap();
        assert!(read_headers(&mut stream)
            .await
            .starts_with("GET /resource HTTP/1.1"));
        respond(&mut stream).await;
    });
    let client = proxy
        .policy()
        .unwrap()
        .apply(ClientBuilder::new())
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap();
    assert_eq!(
        client
            .get("http://proxy-test.invalid/resource")
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap(),
        "proxied"
    );
    server.await.unwrap();
}

#[tokio::test]
async fn direct_mode_clears_existing_proxies() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/resource", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let headers = read_headers(&mut stream).await;
        assert!(headers.starts_with("GET /resource HTTP/1.1"));
        assert!(!headers.to_ascii_lowercase().contains("proxy-authorization"));
        respond(&mut stream).await;
    });
    let builder = ClientBuilder::new().proxy(Proxy::all("http://127.0.0.1:1").unwrap());
    let client = Policy::Direct
        .apply(builder)
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap();
    assert_eq!(
        client.get(url).send().await.unwrap().text().await.unwrap(),
        "proxied"
    );
    server.await.unwrap();
}
