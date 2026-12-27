import { io } from 'socket.io-client';
import { execFileSync } from 'node:child_process';

const BASE = 'http://localhost:3000';

async function joinOpen(displayName, os, deviceId) {
  const res = await fetch(`${BASE}/api/auth/join-open`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName, os, webrtcCapable: true, deviceId }),
  });
  if (!res.ok) throw new Error(`join-open failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return data.session;
}

function connectSocket(session) {
  return new Promise((resolve, reject) => {
    const sock = io(BASE, {
      auth: { token: session.token },
      transports: ['websocket'],
      reconnection: false,
    });
    sock.on('connect', () => resolve(sock));
    sock.on('connect_error', reject);
  });
}

function queryTopology() {
  const out = execFileSync(
    'playwright-cli',
    [
      'eval',
      '() => { const svg = document.querySelector(\'[data-testid="swarm-svg-topology"]\'); const cap = document.querySelector(\'[data-testid="topology-flow-caption"]\'); return JSON.stringify({ nodeCount: svg?.getAttribute("data-node-count"), active: svg?.getAttribute("data-active-count"), sleeping: svg?.getAttribute("data-sleeping-count"), links: svg?.getAttribute("data-link-count"), p2pLinks: svg?.getAttribute("data-p2p-links"), httpLinks: svg?.getAttribute("data-http-links"), caption: cap?.textContent?.trim() }); }',
    ],
    { encoding: 'utf8' }
  );
  const match = out.match(/Result"([^"]+)"/);
  return match ? JSON.parse(match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\')) : out.trim();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const camille1 = await joinOpen('Camille L.', 'android', 'dev-camille-test');
const lucas = await joinOpen('Lucas M.', 'windows', 'dev-lucas-test');
const sarah = await joinOpen('Sarah K.', 'macos', 'dev-sarah-test');

const sCamille1 = await connectSocket(camille1);
const sLucas = await connectSocket(lucas);
const sSarah = await connectSocket(sarah);

await sleep(700);
// Emit a real P2P transfer notification from Lucas -> Sarah so the orbital arrow animates
sSarah.emit('swarm:p2p-chunk-received', {
  fromPeerId: lucas.peerId,
  fileId: 'demo-file',
  chunkIndex: 0,
  bytes: 1024 * 1024,
});
await sleep(700);

console.log('STEP 1 (3 active + 1 P2P link):', JSON.stringify(queryTopology()));
execFileSync('playwright-cli', ['screenshot', '--filename=.playwright-cli/v4-orbital-p2p-live.png'], { stdio: 'inherit' });

// Disconnect Camille (simulates Wi-Fi drop / screen lock)
sCamille1.disconnect();
await sleep(700);
console.log('STEP 2 (Camille sleeping):', JSON.stringify(queryTopology()));
execFileSync('playwright-cli', ['screenshot', '--filename=.playwright-cli/v3-orbital-sleeping.png'], { stdio: 'inherit' });

// Immediately rejoin Camille with a BRAND-NEW token and SAME deviceId
const camille2 = await joinOpen('Camille L.', 'android', 'dev-camille-test');
const sCamille2 = await connectSocket(camille2);
await sleep(700);
console.log('STEP 3 (Camille quick reconnect — must be 3 nodes, 3 active, 0 sleeping):', JSON.stringify(queryTopology()));

// Clean up sockets
sCamille2.disconnect();
sLucas.disconnect();
sSarah.disconnect();
await sleep(200);
process.exit(0);
