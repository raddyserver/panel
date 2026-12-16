use std::process::ExitCode;

use clap::Parser;
use raddy_panel::config::PanelConfig;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> ExitCode {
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

    let config = PanelConfig::parse();
    match raddy_panel::run(config).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("error: {err:#}");
            ExitCode::FAILURE
        }
    }
}
