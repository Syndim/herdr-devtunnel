'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { setTimeout } = require('node:timers/promises');

const root = process.env.HERDR_TEST_FIXTURE_ROOT;

function publish(name, value) {
    const temporary = path.join(root, name + '.' + process.pid);
    fs.writeFileSync(temporary, String(value));
    fs.renameSync(temporary, path.join(root, name));
}

exports.TunnelAccessTokenProperties = {
    tryParse(token) {
        assert.match(token, /^fixture-connect-\d+$/);
        return { tunnelId: 'fixture', clusterId: 'use2' };
    },
};
exports.ManagementApiVersions = { Version20230927preview: '2023-09-27-preview' };
exports.TunnelManagementHttpClient = class {
    async getTunnel(locator, { accessToken }) {
        assert.deepEqual(locator, { tunnelId: 'fixture', clusterId: 'use2' });
        assert.match(accessToken, /^fixture-connect-\d+$/);
        return { endpoints: [{}] };
    }
};
exports.TunnelRelayTunnelClient = class {
    async connect(tunnel, options) {
        assert.equal(this.acceptLocalConnectionsForForwardedPorts, false);
        assert.deepEqual(options, { enableReconnect: false, enableRetry: false });
        publish('sdk-token', tunnel.accessTokens.connect);
        publish('connect-pid', process.pid);
        const gate = process.env.HERDR_TEST_FIXTURE_CONNECT_GATE;
        if (gate) {
            publish('connect-' + gate + '-identity', process.pid);
            while (!fs.existsSync(path.join(root, 'connect-' + gate + '-release'))) {
                await setTimeout(10);
            }
        }
    }

    async waitForForwardedPort(port) {
        assert.equal(port, Number(process.env.HERDR_TEST_FIXTURE_PORT));
    }

    async connectToForwardedPort(port) {
        const socket = net.createConnection({ port, host: '127.0.0.1', allowHalfOpen: true });
        await once(socket, 'connect');
        return socket;
    }

    async dispose() {}
};
