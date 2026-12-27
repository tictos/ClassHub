import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AuthStore } from '../server/authStore.ts';
import { FileStore } from '../server/fileStore.ts';
import { generateEphemeralHotspotCredentials } from '../server/hotspotManager.ts';
import { SwarmCoordinator } from '../server/swarmCoordinator.ts';
import type { PeerPresence } from '../src/types/mesh.ts';
import { buildRelayHubName, computeCascadeWavePlan } from '../src/utils/cascadeRelay.ts';
import {
  ACTIVE_HTTP_LINK_TTL_MS,
  ACTIVE_LINK_TTL_MS,
  computeDirectionalTopologyLayout,
  computeSwarmTopologyLayout,
  HUB_NODE_ID,
  shouldShowTopologyView,
} from '../src/utils/swarmTopologyLayout.ts';

test('generateEphemeralHotspotCredentials produces unique single-use SSID and 12-char WPA2 password', () => {
  const first = generateEphemeralHotspotCredentials('DIRECT-CM');
  const second = generateEphemeralHotspotCredentials('DIRECT-CM');

  assert.match(first.ssid, /^DIRECT-CM-[23456789A-HJ-NP-Z]{4}$/);
  assert.match(first.password, /^[23456789A-HJ-NP-Z]{12}$/);
  assert.ok(first.password.length >= 8 && first.password.length <= 63);
  assert.notEqual(first.password, second.password);
  assert.notEqual(first.ssid + first.password, second.ssid + second.password);
});

test('FileStore computes exact full SHA-256 checksum on registered uploaded files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classmesh-sha-test-'));
  try {
    const store = new FileStore(tmpDir);
    const payload = Buffer.from('ClassMesh P2P — Bit-exact integrity check payload 2026!', 'utf8');
    const expectedSha = crypto.createHash('sha256').update(payload).digest('hex');

    const incomingFile = path.join(store.incomingDir, 'sample.bin');
    fs.writeFileSync(incomingFile, payload);

    const meta = store.registerUploadedFile({
      tempFilePath: incomingFile,
      originalName: 'Cours_Test.pdf',
      size: payload.length,
      mimeType: 'application/pdf',
      category: 'course',
      targetOs: 'all',
      uploadedBy: 'Prof. Test',
    });

    assert.equal(meta.sha256, expectedSha);
    assert.equal(meta.sha256Short, expectedSha.slice(0, 12));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SwarmCoordinator rejects self-links, prunes expired links, and cleans orphan links on disconnect', () => {
  const swarm = new SwarmCoordinator();
  swarm.registerPeer({ peerId: 'p1', displayName: 'Alice', role: 'student', os: 'android', webrtcCapable: true });
  swarm.registerPeer({ peerId: 'p2', displayName: 'Bob', role: 'student', os: 'windows', webrtcCapable: true });

  // Self-link must be ignored
  swarm.recordPeerTransfer({ fromPeerId: 'p1', toPeerId: 'p1', fileId: 'f1', chunkIndex: 0, bytes: 1024 });
  assert.equal(swarm.getTelemetry(0, 1000).activeP2PLinks, 0);

  // Valid link recorded
  swarm.recordPeerTransfer({ fromPeerId: 'p1', toPeerId: 'p2', fileId: 'f1', chunkIndex: 1, bytes: 2048 });
  assert.equal(swarm.getTelemetry(0, 1000).activeP2PLinks, 1);

  // Prune after TTL expiry
  const pruned = swarm.pruneExpiredLinks(Date.now() + ACTIVE_LINK_TTL_MS + 100);
  assert.equal(pruned, true);
  assert.equal(swarm.getTelemetry(0, 1000).activeP2PLinks, 0);

  // Re-add and disconnect peer -> link must vanish cleanly
  swarm.recordPeerTransfer({ fromPeerId: 'p1', toPeerId: 'p2', fileId: 'f1', chunkIndex: 2, bytes: 2048 });
  swarm.removePeer('p2');
  assert.equal(swarm.getTelemetry(0, 1000).activeP2PLinks, 0);
});

function makePeer(peerId: string, name: string, role: PeerPresence['role'] = 'student'): PeerPresence {
  return {
    peerId,
    displayName: name,
    role,
    os: 'windows',
    joinedAt: '2026-11-29T00:00:00.000Z',
    webrtcCapable: true,
    activeFiles: [],
    seedingChunksCount: role === 'student' ? 3 : 0,
    bytesFromHost: 0,
    bytesFromPeers: 0,
    bytesUploadedToPeers: 0,
  };
}

test('computeSwarmTopologyLayout keeps all 24 dual-ring nodes and labels strictly within canvas bounds and filters stale links', () => {
  const peers: PeerPresence[] = [
    makePeer('host-0', 'PC Prof', 'host'),
    ...Array.from({ length: 24 }, (_, idx) =>
      makePeer(`peer-${String(24 - idx).padStart(2, '0')}`, `Étudiant Très Long Nom ${idx + 1}`, 'student')
    ),
  ];

  const now = 1_000_000;
  const activeLinks = [
    { fromPeerId: 'peer-01', toPeerId: 'peer-02', fileId: 'f1', chunkIndex: 0, updatedAt: now - 2000 },
    { fromPeerId: 'peer-01', toPeerId: 'peer-01', fileId: 'f1', chunkIndex: 1, updatedAt: now - 1000 }, // self -> filtered
    { fromPeerId: 'peer-03', toPeerId: 'peer-04', fileId: 'f1', chunkIndex: 2, updatedAt: now - 20_000 }, // expired -> filtered
    { fromPeerId: 'peer-03', toPeerId: 'ghost-99', fileId: 'f1', chunkIndex: 3, updatedAt: now - 500 }, // orphan -> filtered
  ];

  const layout = computeSwarmTopologyLayout(peers, activeLinks, 620, 304, now);

  assert.equal(layout.nodes.length, 24); // host excluded from orbit
  assert.equal(layout.ringRadii.length, 2); // dual ring activated for > 12 peers
  assert.equal(layout.nodes[0].peer.peerId, 'peer-01'); // deterministic sorted order
  assert.equal(layout.links.length, 1); // only the single valid fresh link remains

  for (const node of layout.nodes) {
    assert.ok(node.x - node.radius > 0 && node.x + node.radius < layout.width, `Node X out of bounds: ${node.x}`);
    assert.ok(node.y - node.radius > 0 && node.y + node.radius < layout.height, `Node Y out of bounds: ${node.y}`);
    assert.ok(node.labelY >= 12 && node.labelY <= layout.height - 10, `Label Y clipped: ${node.labelY}`);
    assert.ok(node.labelX >= 40 && node.labelX <= layout.width - 40, `Label X clipped: ${node.labelX}`);
  }
});

test('computeCascadeWavePlan calculates exact multi-wave relay counts for 8, 30, and 50 students', () => {
  const small = computeCascadeWavePlan(8, 8);
  assert.equal(small.wavesNeeded, 1);
  assert.equal(small.relaysNeededForWave2, 0);

  const classroom30 = computeCascadeWavePlan(30, 8);
  assert.equal(classroom30.wavesNeeded, 2);
  assert.equal(classroom30.relaysNeededForWave2, 3); // 8 in wave 1 + 3*8=24 in wave 2 -> 30 covered!
  assert.equal(classroom30.steps[0].newlyCovered, 8);
  assert.equal(classroom30.steps[1].activeHubs, 3);
  assert.equal(classroom30.steps[1].cumulativeCovered, 30);

  const lecture50 = computeCascadeWavePlan(50, 8);
  assert.equal(lecture50.wavesNeeded, 2);
  assert.equal(lecture50.relaysNeededForWave2, 6); // 8 + 6*8 = 56 >= 50
  assert.equal(lecture50.steps[1].cumulativeCovered, 50);
});

test('AuthStore tracks relay metadata on claim and clears it cleanly on release', () => {
  const auth = new AuthStore();
  const claim = auth.claimHostSession(buildRelayHubName('Camille', 2), 'windows', true, {
    isRelay: true,
    relayWave: 2,
    relayOriginHub: 'PC Prof',
  });
  assert.equal(claim.ok, true);

  const lock = auth.getHostLockStatus(2);
  assert.equal(lock.isRelay, true);
  assert.equal(lock.relayWave, 2);
  assert.equal(lock.relayOriginHub, 'PC Prof');
  assert.equal(lock.activeHostName, 'Relais Vague 2 — Camille');

  if (claim.ok) {
    auth.releaseHostSession(claim.session.peerId);
  }
  const afterRelease = auth.getHostLockStatus(0);
  assert.equal(afterRelease.hostActive, false);
  assert.equal(afterRelease.isRelay, undefined);
});

test('SwarmCoordinator records Hub->Peer HTTP transfer links cleanly without inflating activeP2PLinks', () => {
  const swarm = new SwarmCoordinator();
  swarm.registerPeer({ peerId: 's1', displayName: 'Nadia', role: 'student', os: 'windows', webrtcCapable: true });

  const startMs = Date.now();
  swarm.recordHostTransfer('s1', 512_000, 'file-1', 0, startMs);

  const midTelemetry = swarm.getTelemetry(0, 1000, startMs + 200);
  assert.equal(midTelemetry.bytesServedByHost, 512_000);
  assert.equal(midTelemetry.activeP2PLinks, 0);
  assert.equal(midTelemetry.activeLinks.length, 1);
  assert.equal(midTelemetry.activeLinks[0].fromPeerId, HUB_NODE_ID);
  assert.equal(midTelemetry.activeLinks[0].toPeerId, 's1');
  assert.equal(midTelemetry.activeLinks[0].transport, 'http');

  // Stream heartbeat keeps HTTP link fresh
  assert.equal(swarm.touchHostStreamActivity('s1', 'file-1', startMs + 2000), true);
  assert.equal(swarm.pruneExpiredLinks(startMs + 2500), false);
  assert.equal(swarm.getTelemetry(0, 1000, startMs + 2500).activeLinks.length, 1);

  // HTTP link expires cleanly after ACTIVE_HTTP_LINK_TTL_MS
  assert.equal(swarm.pruneExpiredLinks(startMs + 2000 + ACTIVE_HTTP_LINK_TTL_MS + 50), true);
  assert.equal(swarm.getTelemetry(0, 1000, startMs + 2000 + ACTIVE_HTTP_LINK_TTL_MS + 50).activeLinks.length, 0);
});

test('computeSwarmTopologyLayout draws Hub->Peer HTTP lines from hub center and curves Peer<->Peer P2P links outward', () => {
  const peers: PeerPresence[] = [
    makePeer('host-0', 'PC Prof', 'host'),
    makePeer('p1', 'Alice', 'student'),
    makePeer('p2', 'Bob', 'student'),
    makePeer('p3', 'Chloé', 'student'),
  ];
  const now = 2_000_000;
  const activeLinks = [
    { fromPeerId: HUB_NODE_ID, toPeerId: 'p1', fileId: 'f1', chunkIndex: 0, updatedAt: now - 400, transport: 'http' as const },
    { fromPeerId: 'p1', toPeerId: 'p2', fileId: 'f1', chunkIndex: 1, updatedAt: now - 400, transport: 'p2p' as const },
  ];

  const layout = computeSwarmTopologyLayout(peers, activeLinks, 680, 276, now);
  assert.equal(layout.links.length, 2);

  const httpLink = layout.links.find((l) => l.transport === 'http');
  assert.ok(httpLink);
  assert.equal(httpLink.fromX, layout.cx);
  assert.equal(httpLink.fromY, layout.cy);

  const p2pLink = layout.links.find((l) => l.transport === 'p2p');
  assert.ok(p2pLink);
  const midX = (p2pLink.fromX + p2pLink.toX) / 2;
  const midY = (p2pLink.fromY + p2pLink.toY) / 2;
  const distMidToHub = Math.hypot(midX - layout.cx, midY - layout.cy);
  const distCtrlToHub = Math.hypot(p2pLink.ctrlX - layout.cx, p2pLink.ctrlY - layout.cy);
  assert.ok(distCtrlToHub > distMidToHub + 10, 'P2P control point should curve outward away from center HUB');
});

test('shouldShowTopologyView restricts Topology strictly to non-mobile computer environments', () => {
  assert.equal(shouldShowTopologyView({ isNativeApp: false, clientOs: 'windows' }), true);
  assert.equal(shouldShowTopologyView({ isNativeApp: false, clientOs: 'macos' }), true);
  assert.equal(shouldShowTopologyView({ isNativeApp: false, clientOs: 'linux' }), true);
  assert.equal(shouldShowTopologyView({ isNativeApp: false, clientOs: 'android' }), false);
  assert.equal(shouldShowTopologyView({ isNativeApp: false, clientOs: 'ios' }), false);
  assert.equal(shouldShowTopologyView({ isNativeApp: true, clientOs: 'android' }), false);
  assert.equal(shouldShowTopologyView({ isNativeApp: true, clientOs: 'windows' }), false);
});

test('computeDirectionalTopologyLayout builds left-to-right Hub/Peer flows, teacher publish arrows, and caps overflow cleanly', () => {
  const now = 3_000_000;
  const peers: PeerPresence[] = [
    makePeer('host-0', 'Hub Salle B204', 'host'),
    makePeer('t-1', 'Prof. Bernard', 'teacher'),
    ...Array.from({ length: 7 }, (_, i) => makePeer(`s-${i + 1}`, `Appareil #${i + 1}`, 'student')),
  ];
  const activeLinks = [
    { fromPeerId: HUB_NODE_ID, toPeerId: 's-1', fileId: 'f1', chunkIndex: 0, updatedAt: now - 300, transport: 'http' as const },
    { fromPeerId: 's-1', toPeerId: 's-2', fileId: 'f1', chunkIndex: 1, updatedAt: now - 300, transport: 'p2p' as const },
  ];

  const layout = computeDirectionalTopologyLayout(peers, activeLinks, (os) => os.toUpperCase(), now, 6);
  assert.equal(layout.hubLabel, 'Hub Salle B204');
  assert.equal(layout.hasRemoteTeachers, true);
  assert.equal(layout.peerCards.length, 6);
  assert.equal(layout.overflowCount, 2); // 8 non-host peers - 6 visible
  assert.equal(layout.broadcastPaths.length, 6);
  assert.equal(layout.publishPaths.length, 1); // remote teacher -> Hub arrow
  assert.equal(layout.publishPaths[0].fromPeerId, 't-1');
  assert.equal(layout.publishPaths[0].toPeerId, HUB_NODE_ID);
  assert.equal(layout.p2pPaths.length, 1);
  assert.equal(layout.p2pPaths[0].active, true);
});

test('SwarmCoordinator.reconcileSleepingDuplicates removes stale sleeping ghost on quick reconnect without touching active peers', () => {
  const swarm = new SwarmCoordinator();
  swarm.registerPeer({
    peerId: 'old-peer',
    displayName: 'Camille',
    role: 'student',
    os: 'android',
    webrtcCapable: true,
    deviceId: 'dev-1',
  });
  swarm.recordHostTransfer('old-peer', 1024, 'f1', 0);

  swarm.registerPeer({
    peerId: 'active-twin',
    displayName: 'Camille',
    role: 'student',
    os: 'android',
    webrtcCapable: true,
    deviceId: 'dev-1',
  });

  swarm.registerPeer({
    peerId: 'other-sleeping',
    displayName: 'Lucas',
    role: 'student',
    os: 'windows',
    webrtcCapable: true,
    deviceId: 'dev-2',
  });

  swarm.markPeerSleeping('old-peer');
  swarm.markPeerSleeping('other-sleeping');

  const removedIds = swarm.reconcileSleepingDuplicates({
    peerId: 'new-peer',
    displayName: 'Camille',
    role: 'student',
    os: 'android',
    deviceId: 'dev-1',
  });

  assert.deepEqual(removedIds, ['old-peer']);
  assert.equal(swarm.getPeer('old-peer'), undefined);
  assert.equal(swarm.getPeer('active-twin')?.connectionState, 'active');
  assert.equal(swarm.getPeer('other-sleeping')?.connectionState, 'sleeping');
  assert.equal(swarm.getTelemetry(0, 1000).activeLinks.length, 0);
});


