'use strict';

const { execFile } = require('node:child_process');
const { createRequire } = require('node:module');
const net = require('node:net');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');

const [sdkDirectory, devtunnel, tunnelName, port, localPort, timeout] = process.argv.slice(1);
const remotePort = Number(port);
const timeoutMs = Number(timeout) * 1000;

class RelayError extends Error {}

async function connectRelay() {
    const loadSdk = createRequire(path.resolve(sdkDirectory, 'package.json'));
    const { TunnelRelayTunnelClient } = loadSdk('@microsoft/dev-tunnels-connections');
    const {
        ManagementApiVersions, TunnelAccessTokenProperties, TunnelManagementHttpClient,
    } = loadSdk('@microsoft/dev-tunnels-management');

    // A transport launch is also the unit of reconnect. Mint a new token each
    // time, and let hc start another transport if this relay session ends.
    let token;
    try {
        const { stdout } = await promisify(execFile)(
            devtunnel, ['token', tunnelName, '--scope', 'connect', '--json'],
            { timeout: timeoutMs, windowsHide: true },
        );
        ({ token } = JSON.parse(stdout));
    } catch {
        throw new RelayError('Could not issue a Dev Tunnels connect token. Check devtunnel user login and tunnel access.');
    }

    const locator = typeof token === 'string' && TunnelAccessTokenProperties.tryParse(token);
    if (!locator?.tunnelId || !locator.clusterId) {
        throw new RelayError('Dev Tunnels CLI returned an invalid connect token.');
    }
    const management = new TunnelManagementHttpClient('hd', ManagementApiVersions.Version20230927preview);
    const relay = new TunnelRelayTunnelClient();
    relay.acceptLocalConnectionsForForwardedPorts = false;
    try {
        const tunnel = await management.getTunnel(
            { tunnelId: locator.tunnelId, clusterId: locator.clusterId },
            { accessToken: token },
        );
        if (!tunnel?.endpoints?.length) {
            throw new Error('Missing relay endpoint');
        }
        tunnel.accessTokens = { connect: token };
        await relay.connect(tunnel, { enableReconnect: false, enableRetry: false });
        await relay.waitForForwardedPort(remotePort);
        return relay;
    } catch {
        await relay.dispose();
        throw new RelayError('Could not connect to the Dev Tunnels relay. Check the tunnel host and remote port.');
    }
}

// Rust sends length-prefixed chunks. A zero length means remote EOF and pipe
// EOF means the owning hd process has exited.
async function forwardInput(relay) {
    let pending = Buffer.alloc(0);
    let sentEof = false;
    for await (const chunk of process.stdin) {
        pending = Buffer.concat([pending, chunk]);
        while (pending.length >= 4) {
            const size = pending.readUInt32BE(0);
            if (size > 16 * 1024 || sentEof) {
                throw new Error('Invalid hd relay input frame.');
            }
            if (pending.length < size + 4) {
                break;
            }
            const data = pending.subarray(4, size + 4);
            pending = pending.subarray(size + 4);
            if (size === 0) {
                relay.end();
                sentEof = true;
            } else {
                await new Promise((resolve, reject) => {
                    relay.write(data, error => error ? reject(error) : resolve());
                });
            }
        }
    }
}

async function main() {
    const sockets = new Set();
    let listener;
    let relay;
    let primary;
    let ready = false;
    const startup = setTimeout(() => {
        console.error('[herdr] Timed out starting the Dev Tunnels SDK transport.');
        process.exit(1);
    }, timeoutMs).unref();
    try {
        if (Number(localPort) !== 0) {
            listener = net.createServer({ allowHalfOpen: true }, async socket => {
                sockets.add(socket);
                socket.on('close', () => sockets.delete(socket));
                socket.on('error', () => socket.destroy());
                if (!ready) {
                    socket.destroy();
                    return;
                }
                try {
                    const stream = await relay.connectToForwardedPort(remotePort);
                    stream.on('error', () => socket.destroy());
                    socket.on('close', () => stream.destroy());
                    if (socket.destroyed) {
                        stream.destroy();
                        return;
                    }
                    socket.pipe(stream).pipe(socket);
                } catch {
                    socket.destroy();
                }
            });
            await new Promise((resolve, reject) => {
                listener.once('error', reject);
                listener.listen(Number(localPort), '127.0.0.1', resolve);
            }).catch(() => {
                throw new RelayError('Could not bind client local port 127.0.0.1:' + localPort);
            });
        }
        relay = await connectRelay();
        primary = await relay.connectToForwardedPort(remotePort);
        ready = true;
        clearTimeout(startup);
        await Promise.race([
            forwardInput(primary),
            pipeline(primary, process.stdout, { end: false }),
        ]);
    } finally {
        clearTimeout(startup);
        ready = false;
        process.stdin.destroy();
        if (listener) {
            listener.close();
        }
        for (const socket of sockets) {
            socket.destroy();
        }
        primary?.destroy();
        await relay?.dispose();
    }
}

// The SDK and the token command can attach credentials to errors and request
// objects. Emit only messages controlled by this program.
main().catch(error => {
    console.error('[herdr] ' + (error instanceof RelayError ? error.message : 'Dev Tunnels SDK transport failed.'));
    process.exitCode = 1;
});
