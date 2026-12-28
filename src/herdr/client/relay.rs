use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context, Result, ensure};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::time::timeout;

use crate::background::runtime_directory;
use crate::herdr::config::ConnectArgs;
use crate::herdr::server::protocol::{MAGIC, read_hello, validate_bootstrap, write_hello};
use crate::herdr::validation::executable;
use crate::process::command::command;
use crate::process::shutdown::shutdown_signal;

pub(crate) fn sdk_runtime() -> Result<(PathBuf, PathBuf)> {
    let node =
        which::which("node").context("Node.js 22 or newer is required for the Dev Tunnels SDK")?;
    let sdk = runtime_directory()?.with_file_name(".herdr-devtunnel-sdk");
    ensure!(
        sdk.join("node_modules/@microsoft/dev-tunnels-connections/package.json")
            .is_file(),
        "Dev Tunnels SDK missing. Run npm install --ignore-scripts --prefix <home>/.herdr-devtunnel-sdk @microsoft/dev-tunnels-connections@1.3.82"
    );
    Ok((node, sdk))
}

pub(crate) async fn connect(args: ConnectArgs) -> Result<()> {
    let c = args.connection;
    validate_bootstrap(&args.bootstrap, &c.session)?;
    let (node, sdk) = sdk_runtime()?;
    let mut relay = command(node)
        .args([
            "--input-type=commonjs",
            "--eval",
            include_str!("relay.cjs"),
            "--",
        ])
        .arg(sdk)
        .arg(executable(&c.tools.devtunnel)?)
        .arg(&c.tunnel)
        .arg(c.port.to_string())
        .arg(args.local_port.unwrap_or(0).to_string())
        .arg(c.timeout.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .context("Could not start the Dev Tunnels SDK")?;
    let mut input = relay.stdin.take().context("Missing SDK stdin")?;
    let mut output = relay.stdout.take().context("Missing SDK stdout")?;
    let shutdown = shutdown_signal();
    tokio::pin!(shutdown);

    let transfer = async {
        let mut hello = Vec::new();
        write_hello(&mut hello, &c.session, None).await?;
        input.write_u32(hello.len() as u32).await?;
        input.write_all(&hello).await?;
        let reply = read_hello(&mut output, c.timeout)
            .await
            .context("Dev Tunnels SDK failed before the Herdr bridge handshake")?;
        ensure!(
            reply.protocol == MAGIC && reply.session == c.session && reply.ok == Some(true),
            "Invalid bridge handshake"
        );

        let send = async {
            let mut stdin = tokio::io::stdin();
            let mut buffer = [0; 16 * 1024];
            loop {
                let count = stdin.read(&mut buffer).await?;
                input.write_u32(count as u32).await?;
                if count == 0 {
                    // The zero-length frame half-closes the remote stream. Keep the
                    // pipe open so the helper can still detect loss of its parent.
                    return Ok::<_, anyhow::Error>(());
                }
                input.write_all(&buffer[..count]).await?;
            }
        };
        let receive = async {
            let mut stdout = tokio::io::stdout();
            tokio::io::copy(&mut output, &mut stdout).await?;
            stdout.flush().await?;
            Ok::<_, anyhow::Error>(())
        };
        tokio::pin!(send, receive);
        tokio::select! {
            result = &mut send => { result?; receive.await }
            result = &mut receive => result,
        }
    };

    tokio::select! {
        result = transfer => result?,
        result = &mut shutdown => return result,
    }
    drop(input);
    let status = timeout(Duration::from_secs(5), relay.wait())
        .await
        .context("Dev Tunnels SDK did not shut down in time")??;
    ensure!(status.success(), "Dev Tunnels SDK exited unsuccessfully");
    Ok(())
}
