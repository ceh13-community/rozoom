//! Reachability probe behind "Test connection" in Backup (S3 bucket) and GitOps
//! (git repository URL).
//!
//! The probe sends one HEAD request and returns the HTTP status; the panels turn
//! the status into their message. It does what the bundled curl did before
//! (`curl -sI --max-time <n> -w %{http_code}`), so the app no longer ships a curl
//! binary:
//!
//! - the time limit is fixed per probe (8 s for S3, 6 s for git) and covers the
//!   whole request, like `--max-time`;
//! - redirects are not followed: a 301 is reported as a 301, as curl without -L did;
//! - the proxy comes from the environment (HTTPS_PROXY, HTTP_PROXY, ALL_PROXY and
//!   NO_PROXY, lower case too) and, on macOS and Windows, from the system settings.
//!   Unlike curl, upper-case HTTP_PROXY is also read for http:// URLs;
//! - certificates are trusted when the system store trusts them (SSL_CERT_FILE and
//!   SSL_CERT_DIR are read there), when they are in the built-in Mozilla roots, or
//!   when they are in the PEM bundle named by CURL_CA_BUNDLE, or by AWS_CA_BUNDLE
//!   for S3 and GIT_SSL_CAINFO for git. The bundle is added to the other roots; in
//!   curl CURL_CA_BUNDLE replaces the system store. A bundle that is named but cannot
//!   be read fails the probe instead of being skipped.
//!
//! Only http and https URLs are probed.

use std::time::Duration;

use serde::Deserialize;
use tauri_plugin_http::reqwest;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProbeKind {
    S3,
    Git,
}

impl ProbeKind {
    fn timeout(self) -> Duration {
        match self {
            ProbeKind::S3 => Duration::from_secs(8),
            ProbeKind::Git => Duration::from_secs(6),
        }
    }

    /// Environment variables that name an extra CA bundle, in the order they are read.
    fn ca_bundle_vars(self) -> &'static [&'static str] {
        match self {
            ProbeKind::S3 => &["CURL_CA_BUNDLE", "AWS_CA_BUNDLE"],
            ProbeKind::Git => &["CURL_CA_BUNDLE", "GIT_SSL_CAINFO"],
        }
    }
}

fn checked_url(raw: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw).map_err(|e| format!("Invalid URL: {e}"))?;
    match url.scheme() {
        "http" | "https" if url.host_str().is_some() => Ok(url),
        "http" | "https" => Err("Invalid URL: no host".to_string()),
        other => Err(format!(
            "Only http and https URLs can be tested, not {other}"
        )),
    }
}

/// Certificates from the bundles named in the environment for this probe.
fn extra_ca_certificates(
    kind: ProbeKind,
    var: impl Fn(&str) -> Option<String>,
) -> Result<Vec<reqwest::Certificate>, String> {
    let mut certificates = Vec::new();
    for name in kind.ca_bundle_vars() {
        let Some(path) = var(name).filter(|p| !p.trim().is_empty()) else {
            continue;
        };
        let pem = std::fs::read(&path)
            .map_err(|e| format!("CA bundle from {name} ({path}) could not be read: {e}"))?;
        let found = reqwest::Certificate::from_pem_bundle(&pem)
            .map_err(|e| format!("CA bundle from {name} ({path}) is not valid PEM: {e}"))?;
        if found.is_empty() {
            return Err(format!(
                "CA bundle from {name} ({path}) holds no certificate"
            ));
        }
        certificates.extend(found);
    }
    Ok(certificates)
}

async fn head_status(
    url: reqwest::Url,
    timeout: Duration,
    extra_ca: Vec<reqwest::Certificate>,
) -> Result<u16, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(timeout)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("rozoom/", env!("CARGO_PKG_VERSION")));
    for certificate in extra_ca {
        builder = builder.add_root_certificate(certificate);
    }
    let client = builder
        .build()
        .map_err(|e| format!("HTTP client could not start: {e}"))?;
    let response = client.head(url).send().await.map_err(describe_error)?;
    Ok(response.status().as_u16())
}

/// The error with its causes ("error sending request" alone says nothing), without the
/// URL: reqwest appends it, and its path and query (bucket, repository) would land in the
/// log. The panel shows the URL next to the result anyway.
fn describe_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        return "No response before the time limit".to_string();
    }
    let error = error.without_url();
    let mut text = error.to_string();
    let mut source = std::error::Error::source(&error);
    while let Some(cause) = source {
        text.push_str(": ");
        text.push_str(&cause.to_string());
        source = cause.source();
    }
    text
}

/// HTTP status of a HEAD request to `url`, or why there is none.
#[tauri::command]
pub async fn http_head_status(url: String, kind: ProbeKind) -> Result<u16, String> {
    let url = checked_url(&url)?;
    let extra_ca = extra_ca_certificates(kind, |name| std::env::var(name).ok())?;
    let host = url.host_str().unwrap_or_default().to_string();
    let result = head_status(url, kind.timeout(), extra_ca).await;
    match &result {
        Ok(status) => log::info!("http probe {kind:?} {host}: HTTP {status}"),
        Err(e) => log::warn!("http probe {kind:?} {host} failed: {e}"),
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    /// One-connection HTTP server: answers `response` and returns the request it got.
    async fn serve_once(response: &'static str) -> (String, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = socket.read(&mut buf).await.unwrap();
            socket.write_all(response.as_bytes()).await.unwrap();
            socket.shutdown().await.ok();
            String::from_utf8_lossy(&buf[..n]).to_string()
        });
        (format!("http://{addr}"), task)
    }

    fn client_url(base: &str, path: &str) -> reqwest::Url {
        reqwest::Url::parse(&format!("{base}{path}")).unwrap()
    }

    #[test]
    fn time_limits_match_the_old_curl_calls() {
        assert_eq!(ProbeKind::S3.timeout(), Duration::from_secs(8));
        assert_eq!(ProbeKind::Git.timeout(), Duration::from_secs(6));
    }

    #[test]
    fn kind_comes_from_the_webview_in_lower_case() {
        assert_eq!(
            serde_json::from_str::<ProbeKind>("\"s3\"").unwrap(),
            ProbeKind::S3
        );
        assert_eq!(
            serde_json::from_str::<ProbeKind>("\"git\"").unwrap(),
            ProbeKind::Git
        );
        assert!(serde_json::from_str::<ProbeKind>("\"ftp\"").is_err());
    }

    #[test]
    fn only_http_and_https_urls_with_a_host_are_probed() {
        assert!(checked_url("https://s3.eu-central-1.amazonaws.com/b/?list-type=2").is_ok());
        assert!(checked_url("http://minio.local:9000/b/").is_ok());
        assert!(checked_url("file:///etc/passwd").is_err());
        assert!(checked_url("ssh://git@github.com/a/b").is_err());
        assert!(checked_url("http://").is_err());
        assert!(checked_url("").is_err());
    }

    #[test]
    fn ca_bundle_variables_follow_curl_aws_and_git() {
        assert_eq!(
            ProbeKind::S3.ca_bundle_vars(),
            ["CURL_CA_BUNDLE", "AWS_CA_BUNDLE"]
        );
        assert_eq!(
            ProbeKind::Git.ca_bundle_vars(),
            ["CURL_CA_BUNDLE", "GIT_SSL_CAINFO"]
        );
    }

    #[test]
    fn no_bundle_named_means_no_extra_certificates() {
        let certs = extra_ca_certificates(ProbeKind::S3, |_| None).unwrap();
        assert!(certs.is_empty());
        let certs = extra_ca_certificates(ProbeKind::Git, |_| Some("  ".to_string())).unwrap();
        assert!(certs.is_empty());
    }

    #[test]
    fn a_named_bundle_that_cannot_be_used_fails_the_probe() {
        let missing = extra_ca_certificates(ProbeKind::S3, |name| {
            (name == "AWS_CA_BUNDLE").then(|| "/nonexistent/rozoom-ca.pem".to_string())
        })
        .unwrap_err();
        assert!(missing.contains("AWS_CA_BUNDLE"), "{missing}");

        let dir = std::env::temp_dir().join(format!("rozoom-probe-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let empty = dir.join("empty.pem");
        std::fs::write(&empty, "not a certificate\n").unwrap();
        let path = empty.to_string_lossy().to_string();
        let unusable = extra_ca_certificates(ProbeKind::Git, |name| {
            (name == "GIT_SSL_CAINFO").then(|| path.clone())
        })
        .unwrap_err();
        assert!(unusable.contains("GIT_SSL_CAINFO"), "{unusable}");
        std::fs::remove_file(&empty).ok();
        std::fs::remove_dir(&dir).ok();
    }

    #[tokio::test]
    async fn returns_the_status_of_a_head_request() {
        let (base, request) =
            serve_once("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n").await;
        let status = head_status(
            client_url(&base, "/bucket/?list-type=2&max-keys=1"),
            Duration::from_secs(5),
            vec![],
        )
        .await
        .unwrap();
        assert_eq!(status, 403);
        let request = request.await.unwrap();
        assert!(
            request.starts_with("HEAD /bucket/?list-type=2&max-keys=1 HTTP/1.1"),
            "{request}"
        );
    }

    #[tokio::test]
    async fn does_not_follow_redirects() {
        let (base, _request) = serve_once(
            "HTTP/1.1 301 Moved Permanently\r\nlocation: http://127.0.0.1:9/elsewhere\r\ncontent-length: 0\r\n\r\n",
        )
        .await;
        let status = head_status(
            client_url(&base, "/repo/info/refs"),
            Duration::from_secs(5),
            vec![],
        )
        .await
        .unwrap();
        assert_eq!(status, 301);
    }

    #[tokio::test]
    async fn gives_up_at_the_time_limit() {
        // Accepts and never answers.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let _hold = tokio::spawn(async move {
            let (_socket, _) = listener.accept().await.unwrap();
            tokio::time::sleep(Duration::from_secs(30)).await;
        });
        let started = std::time::Instant::now();
        let error = head_status(
            client_url(&format!("http://{addr}"), "/"),
            Duration::from_millis(300),
            vec![],
        )
        .await
        .unwrap_err();
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(error, "No response before the time limit");
    }

    #[tokio::test]
    async fn an_unreachable_host_is_an_error_not_a_status() {
        // Port 9 (discard) on loopback is closed on CI runners and dev machines.
        let error = head_status(
            client_url("http://127.0.0.1:9", "/private-bucket/?list-type=2"),
            Duration::from_secs(5),
            vec![],
        )
        .await
        .unwrap_err();
        assert!(!error.is_empty());
        // The error goes to the log: no path or query from the URL in it.
        assert!(!error.contains("private-bucket"), "{error}");
    }

    /// Manual check against a real endpoint, with whatever proxy and CA variables the
    /// shell sets: `ROZOOM_PROBE_URL=https://... ROZOOM_PROBE_KIND=git cargo test
    /// http_probe::tests::live -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "needs the network"]
    async fn live() {
        let url = std::env::var("ROZOOM_PROBE_URL").expect("ROZOOM_PROBE_URL");
        let kind = match std::env::var("ROZOOM_PROBE_KIND").as_deref() {
            Ok("git") => ProbeKind::Git,
            _ => ProbeKind::S3,
        };
        println!(
            "{kind:?} {url} -> {:?}",
            http_head_status(url.clone(), kind).await
        );
    }

    /// Mutates the process environment, so it runs only on request and alone:
    /// `cargo test http_probe -- --ignored --test-threads=1`
    #[tokio::test]
    #[ignore = "sets HTTP_PROXY for the whole process"]
    async fn goes_through_the_proxy_from_the_environment() {
        let (proxy, request) = serve_once("HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n").await;
        std::env::set_var("HTTP_PROXY", &proxy);
        std::env::remove_var("NO_PROXY");
        std::env::remove_var("no_proxy");
        let status = head_status(
            client_url(
                "http://repo.example.invalid",
                "/org/app/info/refs?service=git-upload-pack",
            ),
            Duration::from_secs(5),
            vec![],
        )
        .await;
        std::env::remove_var("HTTP_PROXY");
        assert_eq!(status.unwrap(), 200);
        let request = request.await.unwrap();
        assert!(
            request.starts_with(
                "HEAD http://repo.example.invalid/org/app/info/refs?service=git-upload-pack HTTP/1.1"
            ),
            "{request}"
        );
    }
}
