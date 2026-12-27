import assert from 'node:assert/strict';
import test from 'node:test';
import { io as clientIo } from 'socket.io-client';
import type { SharedFileMeta } from '../src/types/mesh.ts';
import {
  computeCatalogPollIntervalMs,
  hasFileCatalogChanged,
} from '../src/utils/catalogSync.ts';
import { createHubServer } from '../server/hubServer.ts';

const SAMPLE_FILE: SharedFileMeta = {
  id: 'f1',
  name: 'Cours_01.pdf',
  size: 4096,
  mimeType: 'application/pdf',
  category: 'course',
  targetOs: 'all',
  sha256: 'a'.repeat(64),
  sha256Short: 'a'.repeat(12),
  chunkSize: 4096,
  totalChunks: 1,
  isChunkedP2P: false,
  uploadedBy: 'Prof. Martin',
  uploadedAt: '2026-12-27T10:00:00.000Z',
  downloadsCount: 0,
};

test('hasFileCatalogChanged detects additions, deletions, updates, and skips identical snapshots', () => {
  assert.equal(hasFileCatalogChanged([], []), false);
  assert.equal(hasFileCatalogChanged([SAMPLE_FILE], [{ ...SAMPLE_FILE }]), false);

  assert.equal(hasFileCatalogChanged([], [SAMPLE_FILE]), true);
  assert.equal(hasFileCatalogChanged([SAMPLE_FILE], []), true);
  assert.equal(
    hasFileCatalogChanged([SAMPLE_FILE], [{ ...SAMPLE_FILE, name: 'Cours_01_v2.pdf' }]),
    true
  );
  assert.equal(
    hasFileCatalogChanged([SAMPLE_FILE], [{ ...SAMPLE_FILE, downloadsCount: 3 }]),
    true
  );
  assert.equal(
    hasFileCatalogChanged([SAMPLE_FILE], [{ ...SAMPLE_FILE, targetOs: 'android' }]),
    true
  );
  assert.equal(
    hasFileCatalogChanged(
      [SAMPLE_FILE, { ...SAMPLE_FILE, id: 'f2' }],
      [{ ...SAMPLE_FILE, id: 'f2' }, SAMPLE_FILE]
    ),
    true
  );
});

test('computeCatalogPollIntervalMs uses fast fallback when socket is down and lighter safety net when connected', () => {
  assert.equal(
    computeCatalogPollIntervalMs({ socketConnected: false, isNativeApp: true }),
    2500
  );
  assert.equal(
    computeCatalogPollIntervalMs({ socketConnected: false, isNativeApp: false }),
    2500
  );
  assert.equal(
    computeCatalogPollIntervalMs({ socketConnected: true, isNativeApp: true }),
    6000
  );
  assert.equal(
    computeCatalogPollIntervalMs({ socketConnected: true, isNativeApp: false }),
    10000
  );
});

test('GET /api/files sends no-store headers, Capacitor CORS, and live catalog:updated fires on upload, heartbeat, and delete', async () => {
  const hub = createHubServer(0);
  await new Promise<void>((resolve) => hub.httpServer.listen(0, '127.0.0.1', resolve));
  const addr = hub.httpServer.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  let studentSocket: ReturnType<typeof clientIo> | null = null;
  try {
    const hostRes = await fetch(`${baseUrl}/api/host/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Hub Test', os: 'macos', deviceId: 'dev_host_test1' }),
    });
    assert.equal(hostRes.status, 200);
    const hostData = (await hostRes.json()) as {
      session: { token: string; classPin: string };
    };

    const joinRes = await fetch(`${baseUrl}/api/auth/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pin: hostData.session.classPin,
        displayName: 'Mobile Élève',
        os: 'android',
        deviceId: 'dev_student_test1',
      }),
    });
    assert.equal(joinRes.status, 200);
    const joinData = (await joinRes.json()) as { session: { token: string } };

    // Verify no-store anti-cache headers + Capacitor origin CORS
    const filesRes = await fetch(`${baseUrl}/api/files`, {
      headers: {
        Authorization: `Bearer ${joinData.session.token}`,
        Origin: 'capacitor://localhost',
      },
    });
    assert.equal(filesRes.status, 200);
    assert.match(filesRes.headers.get('cache-control') || '', /no-store/i);
    assert.equal(filesRes.headers.get('pragma'), 'no-cache');
    assert.equal(filesRes.headers.get('expires'), '0');
    assert.equal(filesRes.headers.get('access-control-allow-origin'), 'capacitor://localhost');

    // Connect student socket and verify live push when teacher/host uploads a resource
    studentSocket = clientIo(baseUrl, {
      auth: { token: joinData.session.token, webrtcCapable: true },
      transports: ['websocket', 'polling'],
    });
    await new Promise<void>((resolve, reject) => {
      studentSocket!.once('connect', () => resolve());
      studentSocket!.once('connect_error', reject);
    });

    const uploadEventPromise = new Promise<SharedFileMeta[]>((resolve) => {
      const onCatalog = (list: SharedFileMeta[]) => {
        if (Array.isArray(list) && list.some((f) => f.name === 'Nouveau_TP.txt')) {
          studentSocket!.off('catalog:updated', onCatalog);
          resolve(list);
        }
      };
      studentSocket!.on('catalog:updated', onCatalog);
    });

    const form = new FormData();
    form.append('file', new Blob(['Bonjour la classe'], { type: 'text/plain' }), 'Nouveau_TP.txt');
    form.append('targetOs', 'all');
    form.append('category', 'course');
    const upRes = await fetch(`${baseUrl}/api/files`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${hostData.session.token}` },
      body: form,
    });
    assert.equal(upRes.status, 201);
    const upData = (await upRes.json()) as { file: SharedFileMeta };

    const pushedAfterUpload = await uploadEventPromise;
    assert.equal(pushedAfterUpload.length, 1);
    assert.equal(pushedAfterUpload[0].id, upData.file.id);

    // Verify peer:heartbeat wake-up also sends authoritative catalog:updated
    const heartbeatCatalogPromise = new Promise<SharedFileMeta[]>((resolve) => {
      studentSocket!.once('catalog:updated', (list: SharedFileMeta[]) => resolve(list));
    });
    studentSocket.emit('peer:heartbeat');
    const pushedAfterHeartbeat = await heartbeatCatalogPromise;
    assert.equal(pushedAfterHeartbeat.length, 1);
    assert.equal(pushedAfterHeartbeat[0].name, 'Nouveau_TP.txt');

    // Verify deletion pushes live removal without reconnect
    const deleteEventPromise = new Promise<SharedFileMeta[]>((resolve) => {
      const onCatalog = (list: SharedFileMeta[]) => {
        if (Array.isArray(list) && list.length === 0) {
          studentSocket!.off('catalog:updated', onCatalog);
          resolve(list);
        }
      };
      studentSocket!.on('catalog:updated', onCatalog);
    });
    const delRes = await fetch(`${baseUrl}/api/files/${upData.file.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${hostData.session.token}` },
    });
    assert.equal(delRes.status, 200);
    const pushedAfterDelete = await deleteEventPromise;
    assert.equal(pushedAfterDelete.length, 0);
  } finally {
    studentSocket?.disconnect();
    hub.io.close();
    await new Promise<void>((resolve) => hub.httpServer.close(() => resolve()));
    hub.fileStore.purgeSession();
  }
});
