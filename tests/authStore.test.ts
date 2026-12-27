import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuthStore } from '../server/authStore.ts';
import { FileStore } from '../server/fileStore.ts';
import {
  buildWifiQrPayload,
  classifyHotspotCapability,
  detectActiveMacHotspot,
} from '../server/hotspotManager.ts';
import { buildNetworkDiagnosticSummary } from '../server/networkDiagnostic.ts';

test('AuthStore enforces exclusive single active Host lock and allows handover after release', () => {
  const auth = new AuthStore();
  assert.equal(auth.getHostLockStatus().hostActive, false);
  assert.equal(auth.getHostLockStatus().openAccess, false);

  // Person A claims Host -> automatic open access is enabled by default
  const claimA = auth.claimHostSession('PC Alice', 'windows');
  assert.equal(claimA.ok, true);
  assert.equal(auth.getHostLockStatus(2).hostActive, true);
  assert.equal(auth.getHostLockStatus(2).activeHostName, 'PC Alice');
  assert.equal(auth.getHostLockStatus(2).openAccess, true);
  assert.equal(auth.getHostLockStatus(2).filesCount, 2);

  // Person B tries to claim Host at the same time -> rejected
  const claimB = auth.claimHostSession('PC Bob', 'macos');
  assert.equal(claimB.ok, false);
  if (!claimB.ok) {
    assert.equal(claimB.activeHostName, 'PC Alice');
  }

  // Anyone on the network can join instantly without a PIN as read-only student
  const openJoin = auth.authenticateOpenAccess('', 'android');
  assert.equal(openJoin.ok, true);
  if (openJoin.ok) {
    assert.equal(openJoin.session.role, 'student');
    assert.equal(openJoin.session.displayName, 'Appareil #1');
  }

  // Host switches to PIN-protected mode -> open access is rejected with pin_required
  auth.setOpenAccess(false);
  assert.equal(auth.getHostLockStatus().openAccess, false);
  const blockedOpenJoin = auth.authenticateOpenAccess('Camille', 'ios');
  assert.equal(blockedOpenJoin.ok, false);
  if (!blockedOpenJoin.ok) {
    assert.equal(blockedOpenJoin.reason, 'pin_required');
  }

  // Student can still join with Class PIN while Host A is active
  const pinsBefore = auth.getPins();
  const stuJoin = auth.authenticateWithPin(pinsBefore.classPin, 'Camille', 'android');
  assert.equal(stuJoin.ok, true);

  // Person A releases the Hub -> lock freed, old tokens revoked, PINs rotated
  assert.equal(claimA.ok && auth.releaseHostSession(claimA.session.peerId), true);
  assert.equal(auth.getHostLockStatus().hostActive, false);
  if (stuJoin.ok) {
    assert.equal(auth.verifyRawToken(stuJoin.session.token), null);
  }
  if (openJoin.ok) {
    assert.equal(auth.verifyRawToken(openJoin.session.token), null);
  }

  // Nobody can join open or with a PIN while no Host is active
  const openNoHost = auth.authenticateOpenAccess('Lucas', 'linux');
  assert.equal(openNoHost.ok, false);
  if (!openNoHost.ok) {
    assert.equal(openNoHost.reason, 'no_host');
  }

  const joinNoHost = auth.authenticateWithPin(auth.getPins().classPin, 'Lucas', 'linux');
  assert.equal(joinNoHost.ok, false);
  if (!joinNoHost.ok) {
    assert.equal(joinNoHost.reason, 'no_host');
  }

  // Now Person B can claim Host cleanly
  const claimB2 = auth.claimHostSession('PC Bob', 'macos');
  assert.equal(claimB2.ok, true);
  assert.equal(auth.getHostLockStatus().activeHostName, 'PC Bob');
  assert.equal(auth.getHostLockStatus().openAccess, true);
});

test('HotspotManager builds valid escaped Wi-Fi QR payloads and classifies OS capabilities', () => {
  assert.equal(
    buildWifiQrPayload('ClassMesh;Salle:204', 'pass\\word,123'),
    'WIFI:T:WPA;S:ClassMesh\\;Salle\\:204;P:pass\\\\word\\,123;;'
  );
  assert.equal(buildWifiQrPayload('ClassMesh-Open', ''), 'WIFI:T:nopass;S:ClassMesh-Open;;');

  assert.equal(classifyHotspotCapability('win32', true).canAutoToggle, true);
  assert.equal(classifyHotspotCapability('win32', true).canOpenOsSettings, true);
  assert.equal(classifyHotspotCapability('linux', true).canAutoToggle, true);
  assert.equal(classifyHotspotCapability('linux', false).canAutoToggle, false);
  assert.equal(classifyHotspotCapability('darwin', true).fallbackStatus, 'manual_os_required');
  assert.equal(classifyHotspotCapability('darwin', true).canOpenOsSettings, true);

  const macDiag = buildNetworkDiagnosticSummary(
    [
      {
        name: 'bridge100',
        address: '192.168.2.1',
        mac: 'aa:bb:cc:dd:ee:09',
        internal: false,
        family: 'IPv4',
      },
    ],
    3000,
    'macbook-host',
    'darwin'
  );
  assert.equal(detectActiveMacHotspot(macDiag), '192.168.2.1');
});

test('FileStore starts completely empty and only exposes files explicitly uploaded to the session vault', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classmesh-test-vault-'));
  try {
    const store = new FileStore(tmpDir);
    assert.equal(store.listFiles().length, 0);

    // Simulate a file uploaded from the Host's computer
    const incomingFile = path.join(tmpDir, 'incoming-sample.pdf');
    fs.writeFileSync(incomingFile, '%PDF-1.4\nSupport officiel de cours\n');

    const meta = store.registerUploadedFile({
      tempFilePath: incomingFile,
      originalName: 'Cours_Securise.pdf',
      size: 35,
      mimeType: 'application/pdf',
      category: 'course',
      targetOs: 'all',
      uploadedBy: 'PC Alice',
    });

    assert.equal(store.listFiles().length, 1);
    assert.equal(store.listFiles()[0].name, 'Cours_Securise.pdf');
    assert.equal(store.getFileRecord(meta.id)?.meta.id, meta.id);

    // Purging wipes all shared files cleanly
    store.purgeSession();
    assert.equal(store.listFiles().length, 0);
    assert.equal(store.getFileRecord(meta.id), undefined);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FileStore accepts 1 To+ files when disk space allows, rejects only on real low disk (507) or explicit quota (413), and cleans up on abort', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classmesh-test-chunked-'));
  try {
    // Default mode: no artificial 50 Go limit — 1 To (1024^4 bytes) is accepted when OS disk has space
    const oneTbBytes = 1024 * 1024 * 1024 * 1024;
    const tbStore = new FileStore(tmpDir, {
      getAvailableDiskBytes: () => 2 * oneTbBytes,
    });
    assert.equal(tbStore.checkStorageCapacity(oneTbBytes).ok, true);
    assert.ok(tbStore.getEffectiveStorageLimitBytes() > oneTbBytes);

    // Real low OS disk space returns 507 Insufficient Storage
    const lowDiskStore = new FileStore(tmpDir, {
      getAvailableDiskBytes: () => 200 * 1024 * 1024,
    });
    const noDiskSpace = lowDiskStore.checkStorageCapacity(1024 * 1024 * 1024);
    assert.equal(noDiskSpace.ok, false);
    if (!noDiskSpace.ok) {
      assert.equal(noDiskSpace.status, 507);
    }

    // Explicit admin quota override still returns 413 if configured
    const quotaStore = new FileStore(tmpDir, {
      getAvailableDiskBytes: () => 2 * oneTbBytes,
      maxStorageBytes: 10 * 1024 * 1024 * 1024,
    });
    const overQuota = quotaStore.checkStorageCapacity(12 * 1024 * 1024 * 1024);
    assert.equal(overQuota.ok, false);
    if (!overQuota.ok) {
      assert.equal(overQuota.status, 413);
    }

    const store = new FileStore(tmpDir);

    // Multi-chunk upload lifecycle
    const part1 = Buffer.from('AAAA-HEADER-PART-1-');
    const part2 = Buffer.from('BBBB-MIDDLE-PART-2-');
    const part3 = Buffer.from('CCCC-END-PART-3');
    const full = Buffer.concat([part1, part2, part3]);

    const init = store.initChunkedUpload({
      ownerPeerId: 'host-1',
      originalName: 'Ubuntu_24.04_Desktop.iso',
      size: full.length,
      mimeType: 'application/octet-stream',
      category: 'software',
      targetOs: 'linux',
      uploadedBy: 'Mac Hôte',
    });
    assert.equal(init.ok, true);
    if (!init.ok) return;

    // Wrong offset rejected
    const badOffset = await store.appendUploadChunk(init.uploadId, 'host-1', 99, part1);
    assert.equal(badOffset.ok, false);

    // Wrong owner rejected
    const badOwner = await store.appendUploadChunk(init.uploadId, 'other-peer', 0, part1);
    assert.equal(badOwner.ok, false);

    // Valid sequential chunks
    const r1 = await store.appendUploadChunk(init.uploadId, 'host-1', 0, part1);
    assert.equal(r1.ok, true);
    const r2 = await store.appendUploadChunk(init.uploadId, 'host-1', part1.length, part2);
    assert.equal(r2.ok, true);
    const r3 = await store.appendUploadChunk(init.uploadId, 'host-1', part1.length + part2.length, part3);
    assert.equal(r3.ok, true);

    const done = store.completeChunkedUpload(init.uploadId, 'host-1');
    assert.equal(done.ok, true);
    if (!done.ok) return;

    const record = store.getFileRecord(done.meta.id);
    assert.ok(record);
    assert.deepEqual(fs.readFileSync(record.diskPath), full);

    // Abort deletes partial file from incomingDir
    const initAbort = store.initChunkedUpload({
      ownerPeerId: 'host-1',
      originalName: 'Cancelled_7GB.dmg',
      size: 100,
      mimeType: 'application/octet-stream',
      category: 'software',
      targetOs: 'macos',
      uploadedBy: 'Mac Hôte',
    });
    assert.equal(initAbort.ok, true);
    if (initAbort.ok) {
      await store.appendUploadChunk(initAbort.uploadId, 'host-1', 0, Buffer.alloc(10, 7));
      assert.equal(store.abortChunkedUpload(initAbort.uploadId, 'host-1'), true);
      assert.equal(fs.readdirSync(store.incomingDir).length, 0);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Hub HTTP chunked upload API + RFC 7233 Range streaming works end-to-end', async () => {
  const { createHubServer } = await import('../server/hubServer.ts');
  const hub = createHubServer(0);
  await new Promise<void>((resolve) => hub.httpServer.listen(0, '127.0.0.1', () => resolve()));

  try {
    const addr = hub.httpServer.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;

    // Claim Host
    const claimRes = await fetch(`${base}/api/host/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Mac Test', os: 'macos' }),
    });
    assert.equal(claimRes.status, 200);
    const claimJson = (await claimRes.json()) as { session: { token: string } };
    const token = claimJson.session.token;

    const payload = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    const initRes = await fetch(`${base}/api/files/upload/init`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        name: 'Gros_Logiciel.dmg',
        size: payload.length,
        mimeType: 'application/octet-stream',
        category: 'software',
        targetOs: 'macos',
      }),
    });
    assert.equal(initRes.status, 201);
    const { uploadId } = (await initRes.json()) as { uploadId: string };

    // Send 2 binary chunks
    const mid = 16;
    const c1 = await fetch(`${base}/api/files/upload/${uploadId}/chunk`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
        'X-Upload-Offset': '0',
      },
      body: payload.subarray(0, mid),
    });
    assert.equal(c1.status, 200);

    const c2 = await fetch(`${base}/api/files/upload/${uploadId}/chunk`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
        'X-Upload-Offset': String(mid),
      },
      body: payload.subarray(mid),
    });
    assert.equal(c2.status, 200);

    const compRes = await fetch(`${base}/api/files/upload/${uploadId}/complete`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(compRes.status, 201);
    const { file } = (await compRes.json()) as { file: { id: string; size: number } };
    assert.equal(file.size, payload.length);

    // Verify native ?token= Range streaming download (used for 5-7 Go files)
    const rangeRes = await fetch(
      `${base}/api/files/${encodeURIComponent(file.id)}/stream?token=${encodeURIComponent(token)}`,
      { headers: { Range: 'bytes=10-19' } }
    );
    assert.equal(rangeRes.status, 206);
    assert.equal(await rangeRes.text(), 'ABCDEFGHIJ');
  } finally {
    hub.fileStore.purgeSession();
    hub.io.close();
    hub.httpServer.close();
  }
});

test('Student joining by default can upgrade in-session to Teacher via /api/auth/upgrade-teacher and publish files', async () => {
  const { createHubServer } = await import('../server/hubServer.ts');
  const hub = createHubServer(0);
  await new Promise<void>((resolve) => hub.httpServer.listen(0, '127.0.0.1', () => resolve()));

  try {
    const addr = hub.httpServer.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;

    // Host device claims the classroom Hub (first computer)
    const claimRes = await fetch(`${base}/api/host/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'PC Salle 204', os: 'windows' }),
    });
    assert.equal(claimRes.status, 200);
    const claimJson = (await claimRes.json()) as {
      session: { token: string; classPin?: string; teacherPin?: string };
    };
    const classPin = claimJson.session.classPin!;
    const teacherPin = claimJson.session.teacherPin!;
    assert.ok(teacherPin && classPin && teacherPin !== classPin);

    // Second device joins by default (open access -> Student role)
    const joinRes = await fetch(`${base}/api/auth/join-open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: '', os: 'macos' }),
    });
    assert.equal(joinRes.status, 200);
    const joinJson = (await joinRes.json()) as {
      session: { role: string; token: string; peerId: string; displayName: string };
    };
    assert.equal(joinJson.session.role, 'student');
    const studentToken = joinJson.session.token;

    // Class PIN cannot unlock Teacher mode
    const badUpgrade = await fetch(`${base}/api/auth/upgrade-teacher`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${studentToken}`,
      },
      body: JSON.stringify({ pin: classPin }),
    });
    assert.equal(badUpgrade.status, 401);

    // Teacher PIN elevates the active session cleanly & rotates token
    const goodUpgrade = await fetch(`${base}/api/auth/upgrade-teacher`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${studentToken}`,
      },
      body: JSON.stringify({ pin: teacherPin, displayName: 'Prof. Dupont' }),
    });
    assert.equal(goodUpgrade.status, 200);
    const upgraded = (await goodUpgrade.json()) as {
      session: { role: string; token: string; peerId: string; displayName: string };
    };
    assert.equal(upgraded.session.role, 'teacher');
    assert.equal(upgraded.session.displayName, 'Prof. Dupont');
    assert.notEqual(upgraded.session.token, studentToken);
    assert.ok(upgraded.session.peerId.startsWith('prof-'));

    // Old student token is revoked immediately
    assert.equal(hub.authStore.verifyRawToken(studentToken), null);

    // Upgraded Teacher token can publish resources to the Hub
    const initUp = await fetch(`${base}/api/files/upload/init`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${upgraded.session.token}`,
      },
      body: JSON.stringify({
        name: 'Cours_Mac_Prof.pdf',
        size: 12,
        mimeType: 'application/pdf',
        category: 'course',
        targetOs: 'all',
      }),
    });
    assert.equal(initUp.status, 201);
  } finally {
    hub.fileStore.purgeSession();
    hub.io.close();
    hub.httpServer.close();
  }
});

test('Dropbox feature is removed and /api/dropbox endpoints return 404', async () => {
  const { createHubServer } = await import('../server/hubServer.ts');
  const hub = createHubServer(0);
  await new Promise<void>((resolve) => hub.httpServer.listen(0, '127.0.0.1', () => resolve()));

  try {
    const addr = hub.httpServer.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;

    const claimRes = await fetch(`${base}/api/host/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'PC Sans Dropbox', os: 'linux' }),
    });
    assert.equal(claimRes.status, 200);
    const claimJson = (await claimRes.json()) as {
      session: { token: string };
      dropbox?: unknown;
    };
    assert.equal(claimJson.dropbox, undefined);

    const statusRes = await fetch(`${base}/api/hub/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as Record<string, unknown>;
    assert.equal('dropboxOpen' in statusJson, false);

    const dropboxRes = await fetch(`${base}/api/dropbox`, {
      headers: { Authorization: `Bearer ${claimJson.session.token}` },
    });
    assert.equal(dropboxRes.status, 404);
  } finally {
    hub.fileStore.purgeSession();
    hub.io.close();
    hub.httpServer.close();
  }
});

