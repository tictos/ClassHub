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
