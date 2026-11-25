import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HEAVY_CHUNK_SIZE_BYTES,
  HEAVY_FILE_THRESHOLD_BYTES,
  MEDIUM_CHUNK_SIZE_BYTES,
  SwarmCoordinator,
  computeBandwidthSavedPercent,
  computeChunkGeometry,
} from '../server/swarmCoordinator.ts';

test('computeChunkGeometry splits heavy files (>50 Mo) into 1 Mo chunks', () => {
  const size120MB = 120 * 1024 * 1024;
  const geom = computeChunkGeometry(size120MB);
  assert.equal(geom.isChunkedP2P, true);
  assert.equal(geom.chunkSize, HEAVY_CHUNK_SIZE_BYTES);
  assert.equal(geom.totalChunks, 120);
  assert.ok(size120MB >= HEAVY_FILE_THRESHOLD_BYTES);
});

test('computeChunkGeometry splits medium files (>=512 Ko) into 256 Ko chunks and keeps tiny files direct', () => {
  const medium = computeChunkGeometry(2 * 1024 * 1024);
  assert.equal(medium.isChunkedP2P, true);
  assert.equal(medium.chunkSize, MEDIUM_CHUNK_SIZE_BYTES);
  assert.equal(medium.totalChunks, 8);

  const tiny = computeChunkGeometry(120 * 1024);
  assert.equal(tiny.isChunkedP2P, false);
  assert.equal(tiny.totalChunks, 1);

  const iso7GB = 7 * 1024 * 1024 * 1024;
  const ultraHeavy = computeChunkGeometry(iso7GB);
  assert.equal(ultraHeavy.isChunkedP2P, false);
  assert.equal(ultraHeavy.totalChunks, 1);
  assert.equal(ultraHeavy.chunkSize, iso7GB);
});

test('SwarmCoordinator assigns disjoint initial chunks to consecutive students and exposes peer chunks', () => {
  const swarm = new SwarmCoordinator();
  swarm.registerPeer({
    peerId: 'stu-a',
    displayName: 'Alice',
    role: 'student',
    os: 'windows',
    webrtcCapable: true,
  });
  swarm.registerPeer({
    peerId: 'stu-b',
    displayName: 'Bob',
    role: 'student',
    os: 'macos',
    webrtcCapable: true,
  });

  // 20-chunk file on 2.4 GHz reinforced mode (window size = 4)
  const planA = swarm.assignChunksForPeer('stu-a', 'file-1', 20, 1024 * 1024, true);
  assert.deepEqual(planA.initialHostChunks, [0, 1, 2, 3]);

  // Alice announces she received chunks 0 and 1
  swarm.announceChunk('stu-a', 'file-1', 0);
  swarm.announceChunk('stu-a', 'file-1', 1);

  // Bob joins: gets disjoint host chunks [4, 5, 6, 7] and learns Alice holds 0 and 1
  const planB = swarm.assignChunksForPeer('stu-b', 'file-1', 20, 1024 * 1024, true);
  assert.deepEqual(planB.initialHostChunks, [4, 5, 6, 7]);
  assert.deepEqual(planB.peerSources[0], ['stu-a']);
  assert.deepEqual(planB.peerSources[1], ['stu-a']);
});

test('SwarmCoordinator computes bandwidth saved percentage accurately', () => {
  assert.equal(computeBandwidthSavedPercent(0, 0), 0);
  assert.equal(computeBandwidthSavedPercent(100, 300), 75);

  const swarm = new SwarmCoordinator();
  swarm.registerPeer({ peerId: 'stu-a', displayName: 'Alice', role: 'student', os: 'linux', webrtcCapable: true });
  swarm.registerPeer({ peerId: 'stu-b', displayName: 'Bob', role: 'student', os: 'windows', webrtcCapable: true });

  swarm.recordHostTransfer('stu-a', 1024 * 1024);
  swarm.recordPeerTransfer({
    fromPeerId: 'stu-a',
    toPeerId: 'stu-b',
    fileId: 'file-1',
    chunkIndex: 0,
    bytes: 3 * 1024 * 1024,
  });

  const telemetry = swarm.getTelemetry(5000, 10000);
  assert.equal(telemetry.bandwidthSavedPercent, 75);
  assert.equal(telemetry.activeP2PLinks, 1);
  assert.equal(telemetry.studentCount, 2);
});
