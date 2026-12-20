use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    process::ExitCode,
    time::Duration,
};

use clap::Parser;
use raddy_panel::config::{PanelConfig, PanelSubcommand};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> ExitCode {
    let config = PanelConfig::parse();
    if let Some(PanelSubcommand::Mcp(args)) = config.command {
        let _ = raddy_panel::agent_client::ring_provider().install_default();
        return match raddy_panel::mcp::run_stdio_bridge(args).await {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("raddy-panel mcp error: {err:#}");
                ExitCode::FAILURE
            }
        };
    }
    if config.healthcheck {
        return run_healthcheck(config.listen).await;
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("raddy_panel=info,tower_http=info")),
        )
        .with_target(false)
        .compact()
        .init();

    if let Err(err) = raddy_panel::agent_client::ring_provider().install_default() {
        eprintln!("failed to initialize TLS provider: {err:?}");
        return ExitCode::FAILURE;
    }

    match raddy_panel::run(config).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("error: {err:#}");
            ExitCode::FAILURE
        }
    }
}

async fn run_healthcheck(listen: SocketAddr) -> ExitCode {
    let target_ip = match listen.ip() {
        IpAddr::V4(v4) if v4.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(v6) if v6.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
        other => other,
    };
    let target = SocketAddr::new(target_ip, listen.port());
    let url = format!("http://{target}/api/v1/readyz");

    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()
    else {
        return ExitCode::FAILURE;
    };

    match client.get(url).send().await {
        Ok(resp) if resp.status().is_success() => ExitCode::SUCCESS,
        Ok(resp) => {
            eprintln!("healthcheck failed: HTTP {}", resp.status());
            ExitCode::FAILURE
        }
        Err(err) => {
            eprintln!("healthcheck failed: {err}");
            ExitCode::FAILURE
        }
    }
}
