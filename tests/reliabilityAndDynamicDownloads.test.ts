import assert from 'node:assert/strict';
import test from 'node:test';
import { formatContentDisposition } from '../server/fileStore.ts';
import { PEER_SLEEP_GRACE_MS, SwarmCoordinator } from '../server/swarmCoordinator.ts';
import {
  resolveDynamicDownloadCTA,
  type MinimalReleaseArtifact,
} from '../src/utils/dynamicDownloads.ts';
import { detectClientArchSync } from '../src/utils/osDetect.ts';
import {
  PeerHealthTracker,
  executeWithTimeoutAndRetry,
  getExpectedChunkLength,
  isEndgamePhase,
  isSafariOrIOS,
  shouldUseImmediateStreamDownload,
} from '../src/utils/transferReliability.ts';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { resolveUniqueDownloadPath } = require('../electron/downloadPath.cjs') as {
  resolveUniqueDownloadPath: (
    downloadsDir: string,
    rawFilename: string,
    existsFn?: (p: string) => boolean
  ) => string;
};

test('getExpectedChunkLength computes exact full and trailing chunk sizes', () => {
  const file = { size: 1024 * 1024 * 2 + 12345, chunkSize: 1024 * 1024, totalChunks: 3 };
  assert.equal(getExpectedChunkLength(file, 0), 1024 * 1024);
  assert.equal(getExpectedChunkLength(file, 1), 1024 * 1024);
  assert.equal(getExpectedChunkLength(file, 2), 12345);
  assert.equal(getExpectedChunkLength(file, 3), 0);
});

test('isEndgamePhase activates for the final 5% or <= 3 remaining chunks to prevent 97% stalls', () => {
  assert.equal(isEndgamePhase(50, 100), false);
  assert.equal(isEndgamePhase(94, 100), false);
  assert.equal(isEndgamePhase(95, 100), true);
  assert.equal(isEndgamePhase(97, 100), true);
  assert.equal(isEndgamePhase(100, 100), false);
  assert.equal(isEndgamePhase(7, 10), true); // 3 chunks remaining
});

test('PeerHealthTracker cools down stalled/sleeping peers and recovers after expiry or success', () => {
  const tracker = new PeerHealthTracker();
  const t0 = 1_000_000;

  assert.deepEqual(tracker.filterHealthyPeers(['p1', 'p2'], t0), ['p1', 'p2']);

  tracker.recordFailure('p1', t0, 10_000);
  assert.equal(tracker.isHealthy('p1', t0 + 5_000), false);
  assert.deepEqual(tracker.filterHealthyPeers(['p1', 'p2'], t0 + 5_000), ['p2']);

  // Cooldown expires cleanly
  assert.equal(tracker.isHealthy('p1', t0 + 10_001), true);

  // Success resets failure counter
  tracker.recordFailure('p2', t0, 10_000);
  tracker.recordSuccess('p2');
  assert.equal(tracker.isHealthy('p2', t0 + 100), true);
});

test('executeWithTimeoutAndRetry retries transient HTTP stalls and resolves on recovery', async () => {
  let attempts = 0;
  const value = await executeWithTimeoutAndRetry(
    async (_signal, attempt) => {
      attempts += 1;
      if (attempt < 2) {
        throw new Error('Wi-Fi packet drop');
      }
      return 'chunk-ok';
    },
    { timeoutMs: 2000, maxRetries: 4, baseDelayMs: 5 }
  );
  assert.equal(value, 'chunk-ok');
  assert.equal(attempts, 3);
});

test('SwarmCoordinator keeps sleeping peers visible in Topology while excluding them from P2P chunk sources', () => {
  const swarm = new SwarmCoordinator();
  swarm.registerPeer({ peerId: 'p1', displayName: 'Téléphone 1', role: 'student', os: 'android', webrtcCapable: true });
  swarm.registerPeer({ peerId: 'p2', displayName: 'Téléphone 2', role: 'student', os: 'android', webrtcCapable: true });
  swarm.announceChunk('p1', 'file-a', 0);
  swarm.announceChunk('p1', 'file-a', 1);

  // Phone 1 locks its screen -> marked sleeping, NOT deleted!
  const t0 = 5_000_000;
  assert.equal(swarm.markPeerSleeping('p1', t0), true);

  const telemetry = swarm.getTelemetry(0, 1000);
  assert.equal(telemetry.totalPeers, 2);
  const p1 = telemetry.peers.find((p) => p.peerId === 'p1');
  assert.equal(p1?.connectionState, 'sleeping');

  // Phone 2 requesting chunk assignment must NOT be told to fetch from sleeping Phone 1
  const plan = swarm.assignChunksForPeer('p2', 'file-a', 4, 256_000, false);
  assert.equal(plan.peerSources[0], undefined);
  assert.equal(plan.peerSources[1], undefined);

  // Phone 1 wakes up -> immediately active again and re-eligible for P2P
  assert.equal(swarm.wakePeer('p1'), true);
  const planAfterWake = swarm.assignChunksForPeer('p2', 'file-a', 4, 256_000, false);
  assert.deepEqual(planAfterWake.peerSources[0], ['p1']);

  // If Phone 1 sleeps past the 3-minute grace window -> cleanly pruned
  swarm.markPeerSleeping('p1', t0);
  assert.deepEqual(swarm.pruneExpiredSleepingPeers(t0 + PEER_SLEEP_GRACE_MS - 1000), []);
  assert.deepEqual(swarm.pruneExpiredSleepingPeers(t0 + PEER_SLEEP_GRACE_MS + 1), ['p1']);
  assert.equal(swarm.getTelemetry(0, 1000).totalPeers, 1);
});

test('resolveDynamicDownloadCTA matches Windows x64, Windows ARM64, and Android signed APK / Play Store cleanly', () => {
  const catalog: MinimalReleaseArtifact[] = [
    {
      id: 'android',
      platform: 'android',
      title: 'Android Studio',
      archLabel: 'ZIP',
      kind: 'android_studio',
      filename: 'ClassMesh-P2P-1.0.0-Android-Studio.zip',
      downloadUrl: '/api/releases/download/ClassMesh-P2P-1.0.0-Android-Studio.zip',
      sizeBytes: 1_400_000,
      sha256: null,
    },
    {
      id: 'win-x64',
      platform: 'windows',
      title: 'Windows x64',
      archLabel: 'x64',
      kind: 'binary',
      filename: 'ClassMesh-P2P-1.0.0-win-x64.zip',
      downloadUrl: '/api/releases/download/ClassMesh-P2P-1.0.0-win-x64.zip',
      sizeBytes: 150_000_000,
      sha256: null,
    },
    {
      id: 'win-arm64',
      platform: 'windows',
      title: 'Windows ARM64',
      archLabel: 'arm64',
      kind: 'binary',
      filename: 'ClassMesh-P2P-1.0.0-win-arm64.zip',
      downloadUrl: '/api/releases/download/ClassMesh-P2P-1.0.0-win-arm64.zip',
      sizeBytes: 150_000_000,
      sha256: null,
    },
  ];

  const emptyDist = {
    androidSignedApkUrl: '',
    playStoreTestingUrl: '',
    playStoreTesterSignupUrl: '',
    playStoreTestersGroupUrl: '',
  };

  // Windows AMD/Intel
  const win64 = resolveDynamicDownloadCTA('windows', 'x64', catalog, emptyDist);
  assert.deepEqual(win64.action, { type: 'catalog_item', itemId: 'win-x64' });
  assert.match(win64.primaryLabel, /AMD \/ Intel/i);

  // Windows ARM64
  const winArm = resolveDynamicDownloadCTA('windows', 'arm64', catalog, emptyDist);
  assert.deepEqual(winArm.action, { type: 'catalog_item', itemId: 'win-arm64' });
  assert.match(winArm.primaryLabel, /ARM64/i);

  // Android with GitHub signed APK + Play Store testing opt-in
  const androidWithLinks = resolveDynamicDownloadCTA('android', 'arm64', catalog, {
    androidSignedApkUrl: 'https://github.com/example/classmesh/releases/latest/download/ClassMesh-P2P.apk',
    playStoreTestingUrl: 'https://play.google.com/apps/testing/org.classmesh.p2p',
    playStoreTestersGroupUrl: '',
  });
  assert.equal(androidWithLinks.action.type, 'external_url');
  if (androidWithLinks.action.type === 'external_url') {
    assert.match(androidWithLinks.action.url, /github\.com.*\.apk$/);
  }
  assert.equal(androidWithLinks.secondaryAction?.isPlayStore, true);

  // Unavailable Windows entries must fall back to open_modal (or external_url if configured), never broken catalog_item
  const unavailableCatalog: MinimalReleaseArtifact[] = [
    {
      id: 'win-x64',
      platform: 'windows',
      title: 'Windows x64',
      archLabel: 'x64',
      kind: 'unavailable',
      filename: null,
      downloadUrl: null,
      sizeBytes: null,
      sha256: null,
    },
  ];
  const uncompiledWin = resolveDynamicDownloadCTA('windows', 'x64', unavailableCatalog, emptyDist);
  assert.deepEqual(uncompiledWin.action, { type: 'open_modal' });

  const externalWin = resolveDynamicDownloadCTA('windows', 'x64', unavailableCatalog, {
    ...emptyDist,
    windowsX64Url: 'https://github.com/example/classmesh/releases/latest/download/ClassMesh-P2P-win-x64-Setup.exe',
  });
  assert.equal(externalWin.action.type, 'external_url');

  // Android Play Store early access + Google Group testers opt-in
  const androidPlayTest = resolveDynamicDownloadCTA('android', 'arm64', unavailableCatalog, {
    ...emptyDist,
    playStoreTestingUrl: 'https://play.google.com/apps/testing/com.tictechdigital.classmesh',
    playStoreTestersGroupUrl: 'https://groups.google.com/g/testeurs_des_applications',
  });
  assert.equal(androidPlayTest.action.type, 'external_url');
  if (androidPlayTest.action.type === 'external_url') {
    assert.equal(
      androidPlayTest.action.url,
      'https://play.google.com/apps/testing/com.tictechdigital.classmesh'
    );
  }
  assert.equal(
    androidPlayTest.secondaryAction?.url,
    'https://groups.google.com/g/testeurs_des_applications'
  );

  // Arch detection sync heuristics
  assert.equal(detectClientArchSync('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'x64');
  assert.equal(detectClientArchSync('Mozilla/5.0 (Windows NT 10.0; ARM64)'), 'arm64');
});

test('resolveUniqueDownloadPath sanitizes filenames and resolves collisions without overwriting', () => {
  const existing = new Set<string>([
    '/Users/Test/Downloads/Cours_Reseau.pdf',
    '/Users/Test/Downloads/Cours_Reseau (1).pdf',
  ]);
  const existsFn = (candidate: string) => existing.has(candidate.replace(/\\/g, '/'));

  const firstFree = resolveUniqueDownloadPath(
    '/Users/Test/Downloads',
    'TP_Algo.zip',
    existsFn
  );
  assert.match(firstFree.replace(/\\/g, '/'), /\/Users\/Test\/Downloads\/TP_Algo\.zip$/);

  const deduped = resolveUniqueDownloadPath(
    '/Users/Test/Downloads',
    '../Cours_Reseau.pdf',
    existsFn
  );
  assert.match(
    deduped.replace(/\\/g, '/'),
    /\/Users\/Test\/Downloads\/Cours_Reseau \(2\)\.pdf$/
  );

  const sanitized = resolveUniqueDownloadPath(
    '/Users/Test/Downloads',
    'bad:name*?.txt',
    () => false
  );
  assert.match(sanitized.replace(/\\/g, '/'), /\/Users\/Test\/Downloads\/bad_name__\.txt$/);
});

test('shouldUseImmediateStreamDownload routes Safari/iOS, native app, non-P2P, and HTTP fallback to 1-click stream', () => {
  const chromeDesktopUa =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const safariMacUa =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
  const iphoneChromeUa =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1';

  assert.equal(isSafariOrIOS(chromeDesktopUa), false);
  assert.equal(isSafariOrIOS(safariMacUa), true);
  assert.equal(isSafariOrIOS(iphoneChromeUa), true);

  // Desktop Chrome with P2P enabled stays on chunked P2P swarm
  assert.equal(
    shouldUseImmediateStreamDownload({
      isChunkedP2P: true,
      webrtcSupported: true,
      forceHttpFallback: false,
      isNativeApp: false,
      userAgent: chromeDesktopUa,
    }),
    false
  );

  // Small/ultra-heavy direct HTTP files, Safari/iOS, native app, or forced HTTP fallback use immediate stream
  assert.equal(
    shouldUseImmediateStreamDownload({
      isChunkedP2P: false,
      webrtcSupported: true,
      forceHttpFallback: false,
      isNativeApp: false,
      userAgent: chromeDesktopUa,
    }),
    true
  );
  assert.equal(
    shouldUseImmediateStreamDownload({
      isChunkedP2P: true,
      webrtcSupported: true,
      forceHttpFallback: false,
      isNativeApp: false,
      userAgent: safariMacUa,
    }),
    true
  );
  assert.equal(
    shouldUseImmediateStreamDownload({
      isChunkedP2P: true,
      webrtcSupported: true,
      forceHttpFallback: true,
      isNativeApp: false,
      userAgent: chromeDesktopUa,
    }),
    true
  );
  assert.equal(
    shouldUseImmediateStreamDownload({
      isChunkedP2P: true,
      webrtcSupported: true,
      forceHttpFallback: false,
      isNativeApp: true,
      userAgent: chromeDesktopUa,
    }),
    true
  );
});

test('formatContentDisposition emits valid ASCII fallback and RFC 5987 UTF-8 filenames for accented names', () => {
  const header = formatContentDisposition('Séance_1_Été (corrigé).pdf');
  assert.equal(
    header,
    `attachment; filename="Seance_1_Ete (corrige).pdf"; filename*=UTF-8''S%C3%A9ance_1_%C3%89t%C3%A9%20%28corrig%C3%A9%29.pdf`
  );
  // Ensure only valid HTTP header characters (printable US-ASCII)
  assert.equal(/^[\x20-\x7E]+$/.test(header), true);
});

