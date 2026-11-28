//! Standalone host compilation of the production API, not a handler reimplementation.
#![allow(dead_code)]
#![recursion_limit = "256"]

#[path = "../mod.rs"]
mod api;
#[path = "../../config.rs"]
mod config;
#[path = "../../diagnostics.rs"]
mod diagnostics;
#[path = "../../error.rs"]
mod error;
#[cfg(test)]
#[path = "../../settings_store.rs"]
mod settings_store;
#[path = "../../wifi_settings.rs"]
mod wifi_settings;

// Hardware flash and asset delivery are outside this HTTP-only harness.
mod storage {
    #[derive(Default)]
    pub struct Storage {
        pub error: Option<&'static str>,
        pub fail_commit: bool,
    }
    impl Storage {
        pub async fn save_wifi(
            &mut self,
            _: Option<crate::diagnostics::WifiCredentials>,
        ) -> Result<(), &'static str> {
            if self.fail_commit {
                self.error = Some("commit failed");
                return Err("commit failed");
            }
            Ok(())
        }
        pub async fn save(&mut self, config: protocol::CaptureConfig) -> Result<(), &'static str> {
            config.validate().map_err(|_| "invalid configuration")
        }
    }
}
mod web {
    pub mod assets {
        pub fn build<R: picoserve::routing::PathRouter>(
            router: picoserve::Router<R>,
        ) -> picoserve::Router<R> {
            router
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    struct Reply {
        status: u16,
        headers: String,
        body: Vec<u8>,
    }
    impl Reply {
        fn json(&self) -> Value {
            serde_json::from_slice(&self.body).unwrap()
        }
        fn error(&self, status: u16) {
            assert_eq!(
                self.status,
                status,
                "{}",
                String::from_utf8_lossy(&self.body)
            );
            assert!(self.json()["error"].is_string());
            assert!(
                self.headers
                    .to_ascii_lowercase()
                    .contains("cache-control: no-store")
            );
        }
    }

    async fn request(method: &str, path: &str, body: &[u8]) -> Reply {
        request_headers(method, path, body, "").await
    }
    async fn request_headers(method: &str, path: &str, body: &[u8], extra: &str) -> Reply {
        request_access(method, path, body, extra, true).await
    }
    async fn request_access(
        method: &str,
        path: &str,
        body: &[u8],
        extra: &str,
        authorized: bool,
    ) -> Reply {
        eprintln!("{method} {path} ({} bytes)", body.len());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = async {
            let (socket, _) = listener.accept().await.unwrap();
            let app = api::http::router();
            let config = picoserve::Config::new(picoserve::Timeouts {
                start_read_request: embassy_time::Duration::from_secs(2),
                persistent_start_read_request: embassy_time::Duration::from_secs(2),
                read_request: embassy_time::Duration::from_secs(2),
                write: embassy_time::Duration::from_secs(2),
            });
            let mut buffer = [0; 4096];
            picoserve::Server::new_tokio(&app, &config, &mut buffer)
                .serve(socket)
                .await
                .unwrap();
        };
        let client = async {
            let mut socket = tokio::net::TcpStream::connect(address).await.unwrap();
            let authority = if authorized {
                "Host: 192.168.4.1\r\nX-Pico-Setup: 1\r\n"
            } else {
                "Host: evil.example\r\n"
            };
            socket.write_all(format!("{method} {path} HTTP/1.1\r\n{authority}{extra}Connection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n", body.len()).as_bytes()).await.unwrap();
            socket.write_all(body).await.unwrap();
            socket.shutdown().await.unwrap();
            let mut bytes = Vec::new();
            socket.read_to_end(&mut bytes).await.unwrap();
            let split = bytes.windows(4).position(|b| b == b"\r\n\r\n").unwrap();
            let headers = String::from_utf8(bytes[..split].to_vec()).unwrap();
            let status = headers.split_whitespace().nth(1).unwrap().parse().unwrap();
            Reply {
                status,
                headers,
                body: bytes[split + 4..].to_vec(),
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            tokio::join!(server, client).1
        })
        .await
        .expect("host HTTP exchange timed out")
    }

    fn persistent_get(path: &str, close: bool) -> String {
        format!(
            "GET {path} HTTP/1.1\r\nHost: 192.168.4.1\r\nConnection: {}\r\n\r\n",
            if close { "close" } else { "keep-alive" }
        )
    }

    // Read precisely one length-delimited response, leaving any pipelined bytes
    // in the socket rather than hiding a server-side connection-reader discard.
    async fn read_reply(socket: &mut tokio::net::TcpStream, close: bool) -> Reply {
        let mut bytes = Vec::new();
        while !bytes.ends_with(b"\r\n\r\n") {
            bytes.push(socket.read_u8().await.expect("response headers truncated"));
            assert!(bytes.len() <= 4096);
        }
        let headers = String::from_utf8(bytes).unwrap();
        let status = headers.split_whitespace().nth(1).unwrap().parse().unwrap();
        let fields: Vec<_> = headers
            .lines()
            .skip(1)
            .filter_map(|line| line.split_once(':'))
            .collect();
        let lengths: Vec<_> = fields
            .iter()
            .filter(|(name, _)| name.eq_ignore_ascii_case("content-length"))
            .collect();
        assert_eq!(lengths.len(), 1, "{headers}");
        assert!(
            !fields
                .iter()
                .any(|(name, _)| name.eq_ignore_ascii_case("transfer-encoding")),
            "{headers}"
        );
        let connections: Vec<_> = fields
            .iter()
            .filter(|(name, _)| name.eq_ignore_ascii_case("connection"))
            .map(|(_, value)| value.trim().to_ascii_lowercase())
            .collect();
        assert_eq!(
            connections,
            [if close { "close" } else { "keep-alive" }],
            "{headers}"
        );
        let mut body = vec![0; lengths[0].1.trim().parse::<usize>().unwrap()];
        socket
            .read_exact(&mut body)
            .await
            .expect("response body truncated");
        Reply {
            status,
            headers,
            body,
        }
    }

    async fn persistent_capture(pipelined: bool, disconnect: bool) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = async {
            let (socket, _) = listener.accept().await.unwrap();
            let app = api::http::router();
            let config = picoserve::Config::new(picoserve::Timeouts {
                start_read_request: embassy_time::Duration::from_secs(2),
                persistent_start_read_request: embassy_time::Duration::from_secs(2),
                read_request: embassy_time::Duration::from_secs(2),
                write: embassy_time::Duration::from_secs(2),
            })
            .keep_connection_alive();
            let mut buffer = [0; 4096];
            let result = picoserve::Server::new_tokio(&app, &config, &mut buffer)
                .serve(socket)
                .await;
            if !disconnect {
                result.unwrap();
            }
        };
        let client = async {
            let mut socket = tokio::net::TcpStream::connect(address).await.unwrap();
            let paths = [
                "/api/v1/capture/data?capture_id=7&offset=0&length=65536",
                "/api/v1/capture/data?capture_id=7&offset=65536&length=65536",
                "/api/v1/capture/status",
            ];
            if disconnect {
                socket
                    .write_all(persistent_get(paths[0], false).as_bytes())
                    .await
                    .unwrap();
                // Observe the response beginning before dropping the transport.
                // Host TCP may already have buffered the body: this checks cleanup,
                // not deterministic write failure or blocked-writer ownership.
                assert_eq!(socket.read_u8().await.unwrap(), b'H');
                return;
            }
            if pipelined {
                let requests = paths
                    .iter()
                    .enumerate()
                    .map(|(i, path)| persistent_get(path, i == 2))
                    .collect::<String>();
                socket.write_all(requests.as_bytes()).await.unwrap();
            }
            for (i, path) in paths.iter().enumerate() {
                if !pipelined {
                    socket
                        .write_all(persistent_get(path, i == 2).as_bytes())
                        .await
                        .unwrap();
                }
                let reply = read_reply(&mut socket, i == 2).await;
                assert_eq!(reply.status, 200);
                if i < 2 {
                    let (header, samples) = capture_format::decode_chunk(&reply.body).unwrap();
                    assert_eq!(header.id, 7);
                    assert_eq!(header.generation, 9);
                    assert_eq!(header.offset, (i * 65536) as u32);
                    assert_eq!(header.total, 131072);
                    assert_eq!(header.payload_len, 65536);
                    assert_eq!(samples.len(), 65536);
                    for (index, sample) in samples.iter().enumerate() {
                        assert_eq!(*sample, index as u8);
                    }
                } else {
                    assert_eq!(reply.json()["complete"], true);
                }
            }
            assert_eq!(
                socket.read(&mut [0; 1]).await.unwrap(),
                0,
                "explicit close must end the connection"
            );
        };
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            tokio::join!(server, client);
        })
        .await
        .expect("persistent capture exchange timed out");
    }

    fn config_body() -> Value {
        json!({"sample_rate": 1_000_000, "sample_count": 65536, "channel_mask": 255,
            "trigger": {"mode": "immediate", "channel": 0, "level": 1, "value": 0,
                "mask": 255, "pretrigger_percent": 0, "timeout_ms": 0}})
    }

    // One sequential scenario owns the production global state and counter deltas.
    #[test]
    fn actual_http_contract() {
        // Debug builds of the monomorphized embedded router need more than the
        // default libtest thread stack, including when constructing its future.
        std::thread::Builder::new()
            .stack_size(16 * 1024 * 1024)
            .spawn(|| {
                tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap()
                    .block_on(http_contract());
            })
            .unwrap()
            .join()
            .unwrap();
    }

    async fn http_contract() {
        api::STATE.lock().await.storage = Some(storage::Storage::default());
        {
            let mut state = api::STATE.lock().await;
            state.network.mode = "ap";
            state.network.address = heapless::String::try_from("192.168.4.1").unwrap();
        }
        request_access("DELETE", "/api/v1/network/config", b"", "", false)
            .await
            .error(403);
        request_access("POST", "/api/v1/network/restart", b"", "", false)
            .await
            .error(403);
        let initial = request("GET", "/api/v1/network/config", b"").await;
        assert_eq!(initial.status, 200);
        assert!(!initial.json().as_object().unwrap().contains_key("ssid"));
        for headers in [
            "Origin: null\r\n",
            "Sec-Fetch-Site: cross-site\r\n",
            "Origin: https://192.168.4.1\r\n",
        ] {
            request_headers("DELETE", "/api/v1/network/config", b"", headers)
                .await
                .error(403);
        }
        request_headers(
            "POST",
            "/api/v1/network/restart",
            b"",
            "Origin: http://evil.example\r\n",
        )
        .await
        .error(403);
        let network = request(
            "PUT",
            "/api/v1/network/config",
            br#"{"ssid":"test","password":"secret-pass"}"#,
        )
        .await;
        assert_eq!(network.status, 200);
        assert_eq!(network.json()["reboot_required"], true);
        assert!(!String::from_utf8_lossy(&network.body).contains("secret-pass"));
        request(
            "PUT",
            "/api/v1/network/config",
            br#"{"ssid":"","password":"short"}"#,
        )
        .await
        .error(422);
        request("PUT", "/api/v1/network/config", b"{")
            .await
            .error(400);
        request("PUT", "/api/v1/network/config", &[b' '; 1025])
            .await
            .error(413);
        api::STATE.lock().await.network.mode = "station";
        request("DELETE", "/api/v1/network/config", b"")
            .await
            .error(403);
        api::STATE.lock().await.network.mode = "ap";
        assert_eq!(
            request("DELETE", "/api/v1/network/config", b"")
                .await
                .status,
            200
        );
        request_headers(
            "PUT",
            "/api/v1/network/config",
            br#"{"ssid":"test","password":"secret-pass"}"#,
            "Origin: http://evil.example\r\n",
        )
        .await
        .error(403);
        assert_eq!(
            request("POST", "/api/v1/network/restart", b"").await.status,
            200
        );
        assert!(api::RESTART.signaled());
        request("POST", "/api/v1/capture/start", b"")
            .await
            .error(409);
        api::RESTART.reset();
        api::STATE.lock().await.restart_pending = false;
        api::STATE.lock().await.state = protocol::CaptureState::Armed;
        request("POST", "/api/v1/network/restart", b"")
            .await
            .error(409);
        request("DELETE", "/api/v1/network/config", b"")
            .await
            .error(409);
        api::STATE.lock().await.state = protocol::CaptureState::Idle;
        api::STATE.lock().await.storage.as_mut().unwrap().error = Some("unavailable");
        request("DELETE", "/api/v1/network/config", b"")
            .await
            .error(503);
        api::STATE.lock().await.storage.as_mut().unwrap().error = None;
        api::STATE
            .lock()
            .await
            .storage
            .as_mut()
            .unwrap()
            .fail_commit = true;
        request("DELETE", "/api/v1/network/config", b"")
            .await
            .error(500);
        request("DELETE", "/api/v1/network/config", b"")
            .await
            .error(503);
        api::STATE.lock().await.storage = Some(storage::Storage::default());
        let status = request("GET", "/api/v1/status", b"").await;
        assert_eq!(status.status, 200);
        assert_eq!(status.json()["address"], config::AP_ADDRESS.to_string());
        assert_eq!(status.json()["ap_ready"], false);
        diagnostics::set_ap_ready(true);
        let status = request("GET", "/api/v1/status", b"").await.json();
        assert_eq!(status["address"], config::AP_ADDRESS.to_string());
        assert_eq!(status["ap_ready"], true);
        diagnostics::set_ap_ready(false);

        let requests = diagnostics::http_request_count();
        let handler_errors = diagnostics::http_handler_error_count();
        let io_errors = diagnostics::http_io_error_count();
        let valid = serde_json::to_vec(&config_body()).unwrap();
        let mut padded = valid.clone();
        padded.resize(1024, b' ');
        assert_eq!(
            request("PUT", "/api/v1/capture/config", &padded)
                .await
                .status,
            200
        );
        padded.push(b' ');
        request("PUT", "/api/v1/capture/config", &padded)
            .await
            .error(413);
        for body in [b"{".as_slice(), b"{}", b"null", b"[]", b"{} trailing"] {
            request("PUT", "/api/v1/capture/config", body)
                .await
                .error(400);
        }
        let mut trailing = valid.clone();
        trailing.extend_from_slice(b" x");
        request("PUT", "/api/v1/capture/config", &trailing)
            .await
            .error(400);
        request("GET", "/api/v1/missing", b"").await.error(404);
        request("GET", "/missing", b"").await.error(404);
        for (field, value) in [
            ("sample_rate", 123),
            ("sample_count", 0),
            ("sample_count", 3),
            ("sample_count", 131076),
            ("channel_mask", 0),
        ] {
            let mut body = config_body();
            body[field] = json!(value);
            request(
                "PUT",
                "/api/v1/capture/config",
                &serde_json::to_vec(&body).unwrap(),
            )
            .await
            .error(422);
        }
        let mut body = config_body();
        body["trigger"]["pretrigger_percent"] = json!(1);
        request(
            "PUT",
            "/api/v1/capture/config",
            &serde_json::to_vec(&body).unwrap(),
        )
        .await
        .error(422);
        body["trigger"]["level"] = json!(2);
        request(
            "PUT",
            "/api/v1/capture/config",
            &serde_json::to_vec(&body).unwrap(),
        )
        .await
        .error(400);
        {
            let mut s = api::STATE.lock().await;
            s.state = protocol::CaptureState::Armed;
            s.capture_id = 7;
        }
        request("PUT", "/api/v1/capture/config", &valid)
            .await
            .error(409);
        request("POST", "/api/v1/capture/stop", b"")
            .await
            .error(400);
        request("POST", "/api/v1/capture/stop?capture_id=abc", b"")
            .await
            .error(400);
        request("POST", "/api/v1/capture/stop?capture_id=6", b"")
            .await
            .error(409);
        assert!(!api::ABORT.signaled());
        let ack = request("POST", "/api/v1/capture/stop?capture_id=7", b"").await;
        assert_eq!(ack.status, 202);
        assert_eq!(ack.json()["capture_id"], 7);
        assert_eq!(ack.json()["stop_requested"], true);
        assert!(api::ABORT.signaled());
        assert_eq!(api::STATE.lock().await.state, protocol::CaptureState::Armed);
        request(
            "GET",
            "/api/v1/capture/data?capture_id=7&offset=0&length=4",
            b"",
        )
        .await
        .error(409);
        {
            let mut s = api::STATE.lock().await;
            s.state = protocol::CaptureState::Complete;
            s.capture_config = Some(protocol::CaptureConfig {
                sample_count: 131072,
                ..s.config
            });
            s.generation = 9;
            s.captured_samples = 131072;
            s.trigger_index = Some(12);
            let buffer = Box::leak(Box::new(api::CaptureBuffer(
                [0; protocol::MAX_SAMPLE_COUNT],
            )));
            for (i, b) in buffer.0.iter_mut().enumerate() {
                *b = i as u8;
            }
            s.buffer = Some(buffer);
        }
        let mut changed = config_body();
        changed["sample_rate"] = json!(500000);
        changed["sample_count"] = json!(4);
        changed["channel_mask"] = json!(3);
        assert_eq!(
            request(
                "PUT",
                "/api/v1/capture/config",
                &serde_json::to_vec(&changed).unwrap()
            )
            .await
            .status,
            200
        );
        let configured = request("GET", "/api/v1/capture/config", b"").await.json();
        assert_eq!(configured["sample_rate"], 500000);
        let status = request("GET", "/api/v1/capture/status", b"").await.json();
        assert_eq!(status["complete"], true);
        assert_eq!(status["actual_sample_rate"], 1000000);
        assert_eq!(status["sample_count"], 131072);
        for query in [
            "capture_id=6&offset=0&length=4",
            "capture_id=7&offset=131072&length=1",
            "capture_id=7&offset=0&length=0",
            "capture_id=7&offset=no&length=1",
        ] {
            request("GET", &format!("/api/v1/capture/data?{query}"), b"")
                .await
                .error(if query.starts_with("capture_id=6") {
                    409
                } else {
                    400
                });
        }
        for (offset, length, expected) in [(0, usize::MAX, 65536), (131068, 100, 4)] {
            let reply = request(
                "GET",
                &format!("/api/v1/capture/data?capture_id=7&offset={offset}&length={length}"),
                b"",
            )
            .await;
            assert_eq!(reply.status, 200);
            let (header, prefix_len) = capture_format::Header::decode(&reply.body).unwrap();
            assert_eq!(capture_format::decode_chunk(&reply.body).unwrap().0, header);
            assert!(reply.headers.to_ascii_lowercase().contains(&format!(
                "content-length: {}",
                prefix_len + expected as usize
            )));
            assert_eq!(header.id, 7);
            assert_eq!(header.generation, 9);
            assert_eq!(header.sample_rate, 1000000);
            assert_eq!(header.channel_mask, 255);
            assert_eq!(header.trigger_index, Some(12));
            assert_eq!(header.total, 131072);
            assert_eq!(header.offset, offset as u32);
            assert_eq!(header.payload_len, expected);
            assert_eq!(reply.body.len(), prefix_len + expected as usize);
            assert!(
                reply
                    .headers
                    .to_ascii_lowercase()
                    .contains("cache-control: no-store")
            );
            for (i, byte) in reply.body[prefix_len..].iter().enumerate() {
                assert_eq!(*byte, (offset + i) as u8);
            }
        }
        let device = request("GET", "/api/v1/device", b"").await.json();
        // Production handlers compile in this standalone host package, whose
        // Cargo version is independent of the firmware package's version.
        assert_eq!(device["firmware"], env!("CARGO_PKG_VERSION"));
        assert_eq!(device["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(device["max_capture_samples"], protocol::MAX_SAMPLE_COUNT);
        let status = request("GET", "/api/v1/status", b"").await.json();
        assert_eq!(status["actual_sample_rate"], 1000000);
        let counters = request("GET", "/api/v1/diagnostics", b"").await.json();
        assert_eq!(counters["http_request_count"], requests + 35);
        assert_eq!(counters["http_handler_error_count"], handler_errors);
        assert_eq!(counters["http_io_error_count"], io_errors);
        assert_eq!(diagnostics::http_request_count() - requests, 35);
        assert_eq!(diagnostics::http_handler_error_count(), handler_errors);
        assert_eq!(diagnostics::http_io_error_count(), io_errors);

        persistent_capture(false, false).await;
        persistent_capture(true, false).await;
        persistent_capture(false, true).await;
        {
            let state = tokio::time::timeout(std::time::Duration::from_secs(1), api::STATE.lock())
                .await
                .expect("disconnected download retained STATE");
            assert_eq!(state.state, protocol::CaptureState::Complete);
            assert!(state.buffer.is_some());
        }
        assert_eq!(
            request("GET", "/api/v1/capture/status", b"").await.status,
            200
        );
        // This harness has no acquisition task to publish readiness or consume
        // Start. Scope that fixture setup to rearm, then return its buffer.
        let sampler_ready = {
            let mut state = api::STATE.lock().await;
            let previous = state.sampler_ready;
            state.sampler_ready = true;
            previous
        };
        assert!(
            api::COMMAND.try_receive().is_err(),
            "unexpected pending Start"
        );
        let after_cancel = request("POST", "/api/v1/capture/start", b"").await;
        let command = api::COMMAND.try_receive();
        {
            let mut state = api::STATE.lock().await;
            state.sampler_ready = sampler_ready;
            if let Ok(api::Command::Start { buffer, .. }) = command {
                state.buffer = Some(buffer);
                state.state = protocol::CaptureState::Cancelled;
                state.captured_samples = 0;
                state.trigger_index = None;
            }
        }
        api::ABORT.reset();
        assert_eq!(after_cancel.status, 202);
    }
}

#[cfg(test)]
mod settings_tests;
