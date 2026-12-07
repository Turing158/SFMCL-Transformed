use anyhow::{ensure, Result};
use serde::Deserialize;

#[derive(Deserialize)]
pub(super) struct Configuration {
    pub api_url: String,
    #[serde(default)]
    pub fallback_api_urls: Vec<String>,
    #[serde(default)]
    pub shared_node_urls: Vec<String>,
}

pub(super) fn parse(value: &str) -> Result<Configuration> {
    serde_json::from_str(value).map_err(|_| anyhow::anyhow!("SFMCL联机配置无效"))
}

impl Configuration {
    pub fn api_urls(&self) -> Result<Vec<String>> {
        ensure!(self.fallback_api_urls.len() <= 4, "联机备用 API 最多四个");
        let mut urls = Vec::new();
        for value in std::iter::once(&self.api_url).chain(&self.fallback_api_urls) {
            let url = reqwest::Url::parse(value.trim())
                .map_err(|_| anyhow::anyhow!("SFMCL联机 API 配置无效"))?;
            ensure!(
                url.scheme() == "https"
                    && url.host_str().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.path() == "/"
                    && url.query().is_none()
                    && url.fragment().is_none(),
                "联机 API 配置无效，需要 HTTPS 根地址"
            );
            let url = url.as_str().trim_end_matches('/').to_owned();
            if !urls.contains(&url) {
                urls.push(url);
            }
        }
        Ok(urls)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_and_fallback_roots_are_validated_and_deduplicated() {
        let legacy = parse(r#"{"api_url":"https://rooms.invalid"}"#).unwrap();
        assert_eq!(legacy.api_urls().unwrap(), ["https://rooms.invalid"]);
        let multiple = parse(r#"{"api_url":"https://ROOMS.invalid/","fallback_api_urls":["https://backup.invalid/","https://rooms.invalid"]}"#).unwrap();
        assert_eq!(
            multiple.api_urls().unwrap(),
            ["https://rooms.invalid", "https://backup.invalid"]
        );
        for invalid in [
            "",
            "http://private.invalid",
            "https://private.invalid/api",
            "https://user:secret@private.invalid",
            "https://private.invalid/?secret",
            "https://private.invalid/#secret",
            "not-an-api",
        ] {
            let value = serde_json::json!({"api_url":"https://rooms.invalid", "fallback_api_urls":[invalid]});
            let configuration = parse(&value.to_string()).unwrap();
            let error = configuration.api_urls().unwrap_err().to_string();
            assert!(error.contains("API") && !error.contains("private.invalid"));
        }
        assert!(parse(r#"{"api_url":"https://rooms.invalid","fallback_api_urls":false}"#).is_err());
        let too_many = serde_json::json!({"api_url":"https://rooms.invalid", "fallback_api_urls":vec!["https://backup.invalid"; 5]});
        assert!(parse(&too_many.to_string()).unwrap().api_urls().is_err());
    }
}
