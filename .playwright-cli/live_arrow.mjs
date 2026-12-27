import { io } from 'socket.io-client';
import { execFileSync } from 'node:child_process';

const BASE = 'http://localhost:3000';

async function joinOpen(displayName, os, deviceId) {
  const res = await fetch(`${BASE}/api/auth/join-open`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName, os, webrtcCapable: true, deviceId }),
  });
  return (await res.json()).session;
}

function connectSocket(session) {
  return new Promise((resolve, reject) => {
    const sock = io(BASE, { auth: { token: session.token }, transports: ['websocket'], reconnection: false });
    sock.on('connect', () => resolve(sock));
    sock.on('connect_error', reject);
  });
}

const camille = await joinOpen('Camille L.', 'android', 'dev-camille-test');
const lucas = await joinOpen('Lucas M.', 'windows', 'dev-lucas-test');
const sarah = await joinOpen('Sarah K.', 'macos', 'dev-sarah-test');

const sCamille = await connectSocket(camille);
const sLucas = await connectSocket(lucas);
const sSarah = await connectSocket(sarah);

const sendPulse = () => {
  sSarah.emit('swarm:p2p-chunk-received', {
    fromPeerId: lucas.peerId,
    fileId: 'demo-file',
    chunkIndex: Math.floor(Math.random() * 100),
    bytes: 512 * 1024,
  });
};

sendPulse();
const timer = setInterval(sendPulse, 1200);
await new Promise((r) => setTimeout(r, 600));
execFileSync('playwright-cli', ['screenshot', '--filename=.playwright-cli/v5-orbital-p2p-arrow.png'], { stdio: 'inherit' });
clearInterval(timer);

// Switch to light mode & capture one frame with active P2P arrow
sendPulse();
execFileSync('playwright-cli', ['click', 'e15'], { stdio: 'inherit' });
await new Promise((r) => setTimeout(r, 500));
sendPulse();
execFileSync('playwright-cli', ['screenshot', '--filename=.playwright-cli/v6-orbital-light-arrow.png'], { stdio: 'inherit' });

sCamille.disconnect();
sLucas.disconnect();
sSarah.disconnect();
await new Promise((r) => setTimeout(r, 100));
process.exit(0);
