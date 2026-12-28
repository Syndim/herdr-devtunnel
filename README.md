# herdr-devtunnel

`herdr-devtunnel` connects Herdr cores through an owner-only private Microsoft Dev Tunnel. The server exposes an `hc` session through a loopback bridge, and the client registers that bridge as a Herdr machine. Herdr App and the `hc` CLI can then access the remote machine and its spaces without SSH.

> **Unofficial project:** herdr-devtunnel is not affiliated with or endorsed by Herdr or Microsoft.

## Installation

Install `hd` on both the server and client with [mise](https://mise.jdx.dev/):

```sh
mise use -g github:Syndim/herdr-devtunnel@latest
mise exec -- hd --help
```

Releases support Linux x86_64, macOS x86_64 and arm64, and Windows x86_64 and arm64. To build from source instead, use Rust 1.89 or later:

```sh
cargo install --locked --git https://github.com/Syndim/herdr-devtunnel.git
```

## Prerequisites

Install Herdr Core (`hc`) and the Microsoft Dev Tunnels CLI (`devtunnel`) on both machines. The client must use an `hc` that supports `machine add --via`, and the server must use an `hc` that supports `connect --session`.

On Unix, the client also needs `sh` on `PATH`. Windows clients with Herdr Core 0.1.20 or later do not need `sh` for this tunnel. Sign in to Dev Tunnels with the same account and identity provider on both machines.

The client also needs Node.js 22 or newer on the `PATH` inherited by its `hc` core. Install the Microsoft Dev Tunnels SDK once for the user running the client:

```sh
npm install --ignore-scripts --prefix "$HOME/.herdr-devtunnel-sdk" @microsoft/dev-tunnels-connections@1.3.82
```

On Windows, run the command in PowerShell, where `$HOME` is the user profile.

Check the local dependencies and log in:

```sh
# On the server
hd setup --role server --login

# On the client
hd setup --role client --login
```

## Quick start

Start the server as the user that owns the projects and agent credentials:

```sh
hd server start --tunnel agent-host
hd server status
```

The server creates the private tunnel when needed, starts a background bridge, and prints a `CLIENT COMMAND` containing the full tunnel identifier.

`hd server start`, `hd server status`, and `hd server stop` use the last successfully started profile when `--name` is omitted, or `default` if there is no saved profile. Use `--name PROFILE` to manage a specific server.

On the client, use the printed identifier:

```sh
hd client connect --name remote-box --tunnel agent-host.inc1
hc machine ls
hc exec --on remote-box whoami
```

Add `--local-port 45000` to `hd client connect` to forward the tunnel on `127.0.0.1:45000` while the machine is connected. The local port must be free and is saved with the machine for reconnects. Without `--local-port`, the client opens no local TCP listener. `--port` selects the remote tunnel port, which defaults to `43821`.

Each transport launch requests a new connect token from the signed-in Dev Tunnels CLI. After the relay disconnects, Herdr Core starts a new transport and obtains a fresh token. If the CLI login expires, sign in again with `devtunnel user login`.

Use the same local `hc` core in Herdr App and in later `hc` commands. To reconnect specific registered machines after a restart or network interruption, pass `--name` for each one.

```sh
hd client reconnect --name remote-box --name other-box
```

Use `--session` to reconnect all registered tunnel machines in one local `hc` session. Add `--name` to select specific machines in that session.

```sh
hd client reconnect --session work
```

Use `--all` to reconnect all running servers and registered machines.

```sh
hd client reconnect --all
```

## Security

The server accepts only a dedicated private tunnel with no additional tunnel or port access grants. The server bridge and client forwarding port are bound to loopback. Any local process that can reach either endpoint and send the expected handshake can gain `hc` access as the server user. Run both ends on trusted, single-user machines.

## Development

```sh
cargo build
cargo test
```

For an offline fixture run, first cache the locked dependencies with `cargo fetch --locked`, then run `cargo test --locked --offline`.

## License

MIT, see [LICENSE](LICENSE).
