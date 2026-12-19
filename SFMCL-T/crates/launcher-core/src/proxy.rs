//! Launcher-wide HTTP routing, captured before constructing runtime services.
use anyhow::{ensure, Result};
use reqwest::{ClientBuilder, Proxy, Url};
use serde::{Deserialize, Serialize};
use std::sync::RwLock;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProxyMode {
    #[default]
    System,
    Direct,
    Manual,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProxyProtocol {
    #[default]
    Http,
    Https,
    Socks5,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NetworkProxy {
    pub mode: ProxyMode,
    pub protocol: ProxyProtocol,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
}

impl std::fmt::Debug for NetworkProxy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("NetworkProxy")
            .field("mode", &self.mode)
            .field("protocol", &self.protocol)
            .field("host", &self.host)
            .field("port", &self.port)
            .finish_non_exhaustive()
    }
}

impl Default for NetworkProxy {
    fn default() -> Self {
        Self {
            mode: ProxyMode::System,
            protocol: ProxyProtocol::Http,
            host: "127.0.0.1".into(),
            port: 7890,
            username: String::new(),
            password: String::new(),
        }
    }
}

impl NetworkProxy {
    pub fn validate(&self) -> Result<()> {
        self.policy().map(|_| ())
    }

    fn policy(&self) -> Result<Policy> {
        match self.mode {
            ProxyMode::System => Ok(Policy::System),
            ProxyMode::Direct => Ok(Policy::Direct),
            ProxyMode::Manual => {
                let host = self.host.trim();
                ensure!(
                    !host.is_empty()
                        && host.len() <= 253
                        && !host.chars().any(|c| c.is_whitespace() || c.is_control())
                        && !host.contains(['/', '\\', '@', '?', '#']),
                    "代理服务器地址必须是主机名或 IP，不能包含协议、端口或路径"
                );
                ensure!(self.port != 0, "代理端口必须在 1–65535 之间");
                let ipv6 = host
                    .strip_prefix('[')
                    .and_then(|value| value.strip_suffix(']'))
                    .unwrap_or(host)
                    .parse::<std::net::Ipv6Addr>()
                    .ok();
                ensure!(
                    ipv6.is_some() || !host.contains([':', '[', ']']),
                    "代理服务器地址必须是主机名或 IP，不能包含协议、端口或路径"
                );
                let host = ipv6.map_or_else(|| host.to_owned(), |ip| format!("[{ip}]"));
                let scheme = match self.protocol {
                    ProxyProtocol::Http => "http",
                    ProxyProtocol::Https => "https",
                    // Resolve destination names at the proxy as well.
                    ProxyProtocol::Socks5 => "socks5h",
                };
                let url = Url::parse(&format!("{scheme}://{host}:{}", self.port))
                    .map_err(|_| anyhow::anyhow!("代理服务器地址无效"))?;
                ensure!(url.host_str().is_some(), "代理服务器地址无效");
                ensure!(
                    self.username.len() <= 255
                        && self.password.len() <= 255
                        && !self.username.chars().any(char::is_control)
                        && !self.password.chars().any(char::is_control),
                    "代理认证信息不能超过 255 字节或包含控制字符"
                );
                ensure!(
                    !self.username.is_empty() || self.password.is_empty(),
                    "填写代理密码时也需要填写用户名"
                );
                let mut proxy = Proxy::all(url).map_err(|_| anyhow::anyhow!("无法配置网络代理"))?;
                if !self.username.is_empty() {
                    proxy = proxy.basic_auth(&self.username, &self.password);
                }
                Ok(Policy::Manual(proxy))
            }
        }
    }
}

enum Policy {
    System,
    Direct,
    Manual(Proxy),
}

impl Policy {
    fn apply(&self, builder: ClientBuilder) -> ClientBuilder {
        match self {
            Self::System => builder,
            Self::Direct => builder.no_proxy(),
            Self::Manual(proxy) => builder.no_proxy().proxy(proxy.clone()),
        }
    }
}

static POLICY: RwLock<Policy> = RwLock::new(Policy::System);

/// Called on launcher startup. Saving settings requires a restart to replace
/// all long-lived clients together, including in-flight download workflows.
pub fn configure(settings: &NetworkProxy) -> Result<()> {
    let policy = settings.policy()?;
    *POLICY.write().unwrap_or_else(|e| e.into_inner()) = policy;
    Ok(())
}

pub(crate) fn apply(builder: ClientBuilder) -> ClientBuilder {
    POLICY
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .apply(builder)
}

#[cfg(test)]
mod tests;
