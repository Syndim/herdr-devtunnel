use crate::herdr::config::Connection;
#[cfg(not(windows))]
use crate::herdr::validation::shell_quote;
use crate::herdr::validation::via_path;
#[cfg(windows)]
use crate::herdr::validation::windows_quote;
use anyhow::Result;

pub(super) fn via_command(c: &Connection, dt: String, local_port: Option<u16>) -> Result<String> {
    let exe = via_path(std::env::current_exe()?.canonicalize()?)?;
    let mut args = vec![
        exe,
        "client".into(),
        "transport".into(),
        "--tunnel".into(),
        c.tunnel.clone(),
        "--port".into(),
        c.port.to_string(),
        "--session".into(),
        c.session.clone(),
        "--timeout".into(),
        c.timeout.to_string(),
        "--devtunnel".into(),
        dt,
    ];
    if let Some(port) = local_port {
        args.extend(["--local-port".into(), port.to_string()]);
    }
    let via = args
        .iter()
        .map(|arg| {
            #[cfg(windows)]
            let quoted = windows_quote(arg);
            #[cfg(not(windows))]
            let quoted = shell_quote(arg);
            quoted
        })
        .collect::<Vec<_>>()
        .join(" ");
    Ok(via)
}
