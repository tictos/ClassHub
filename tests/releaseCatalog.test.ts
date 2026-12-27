import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildReleaseCatalog, resolveSafeReleasePath } from '../server/releaseCatalog.ts';

test('buildReleaseCatalog prioritizes Windows Setup EXE over ZIP, validates SHA-256, and rejects traversal', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classmesh-releases-test-'));
  try {
    const androidStudioBytes = 'android-studio-zip-bytes';
    const winZipBytes = 'win-x64-zip-bytes';
    const winSetupBytes = 'MZ-win-x64-setup-bytes';
    const winArmSetupBytes = 'MZ-win-arm64-setup-bytes';
    const macTarBytes = 'mac-arm64-tar-gz-bytes';

    fs.writeFileSync(path.join(tmpDir, 'ClassMesh-P2P-1.0.0-Android-Studio.zip'), androidStudioBytes);
    fs.writeFileSync(path.join(tmpDir, 'ClassMesh-P2P-1.0.0-win-x64.zip'), winZipBytes);
    fs.writeFileSync(path.join(tmpDir, 'ClassMesh-P2P-1.0.0-win-x64-Setup.exe'), winSetupBytes);
    fs.writeFileSync(path.join(tmpDir, 'ClassMesh-P2P-1.0.0-win-arm64-Setup.exe'), winArmSetupBytes);
    fs.writeFileSync(path.join(tmpDir, 'ClassMesh-P2P-1.0.0-mac-arm64.tar.gz'), macTarBytes);

    fs.writeFileSync(
      path.join(tmpDir, 'manifest.json'),
      JSON.stringify({
        version: '1.0.0',
        files: {
          'ClassMesh-P2P-1.0.0-Android-Studio.zip': {
            sizeBytes: Buffer.byteLength(androidStudioBytes),
            sha256: 'a'.repeat(64),
          },
          'ClassMesh-P2P-1.0.0-win-x64-Setup.exe': {
            sizeBytes: 999999, // mismatched size must invalidate sha256
            sha256: 'b'.repeat(64),
          },
          'ClassMesh-P2P-1.0.0-win-arm64-Setup.exe': {
            sizeBytes: Buffer.byteLength(winArmSetupBytes),
            sha256: 'c'.repeat(64),
          },
        },
      })
    );

    const catalog = buildReleaseCatalog(tmpDir, '1.0.0');
    const byId = new Map(catalog.items.map((item) => [item.id, item]));

    assert.equal(catalog.items[0]?.id, 'android');
    assert.equal(byId.get('android')?.kind, 'android_studio');
    assert.equal(byId.get('android')?.filename, 'ClassMesh-P2P-1.0.0-Android-Studio.zip');
    assert.equal(
      byId.get('android')?.downloadUrl,
      '/api/releases/download/ClassMesh-P2P-1.0.0-Android-Studio.zip'
    );
    assert.equal(byId.get('android')?.sha256, 'a'.repeat(64));
    assert.equal(
      resolveSafeReleasePath('ClassMesh-P2P-1.0.0-Android-Studio.zip', tmpDir)?.sizeBytes,
      Buffer.byteLength(androidStudioBytes)
    );

    assert.equal(byId.get('win-x64')?.kind, 'binary');
    assert.equal(byId.get('win-x64')?.filename, 'ClassMesh-P2P-1.0.0-win-x64-Setup.exe');
    assert.equal(byId.get('win-x64')?.sha256, null);
    assert.ok(byId.get('win-x64')?.installSteps.some((s) => s.includes('Bureau')));

    assert.equal(byId.get('win-arm64')?.kind, 'binary');
    assert.equal(byId.get('win-arm64')?.filename, 'ClassMesh-P2P-1.0.0-win-arm64-Setup.exe');
    assert.equal(byId.get('win-arm64')?.sha256, 'c'.repeat(64));

    assert.equal(byId.get('mac-arm64')?.kind, 'binary');
    assert.equal(byId.get('mac-arm64')?.platform, 'macos');
    assert.equal(byId.get('mac-arm64')?.filename, 'ClassMesh-P2P-1.0.0-mac-arm64.tar.gz');
    assert.ok(byId.get('mac-arm64')?.firstLaunchCommand?.includes('xattr -cr'));

    // If a real .dmg is added, mac-arm64 prioritizes .dmg over .tar.gz automatically
    fs.writeFileSync(path.join(tmpDir, 'ClassMesh-P2P-1.0.0-mac-arm64.dmg'), 'mac-dmg-bytes');
    // If a real .apk is added, Android flips automatically from android_studio to binary
    fs.writeFileSync(path.join(tmpDir, 'ClassMesh-P2P-1.0.0-android.apk'), 'apk-bytes');
    const updated = buildReleaseCatalog(tmpDir, '1.0.0');
    const androidItem = updated.items.find((i) => i.id === 'android');
    assert.equal(androidItem?.kind, 'binary');
    assert.equal(androidItem?.filename, 'ClassMesh-P2P-1.0.0-android.apk');
    const macItem = updated.items.find((i) => i.id === 'mac-arm64');
    assert.equal(macItem?.kind, 'binary');
    assert.equal(macItem?.filename, 'ClassMesh-P2P-1.0.0-mac-arm64.dmg');

    // Path traversal, manifest.json, and legacy tar.gz strictly blocked
    assert.equal(resolveSafeReleasePath('../package.json', tmpDir), null);
    assert.equal(resolveSafeReleasePath('manifest.json', tmpDir), null);
    assert.equal(resolveSafeReleasePath('ClassMesh-P2P-1.0.0-android-project.tar.gz', tmpDir), null);
    assert.equal(
      resolveSafeReleasePath('ClassMesh-P2P-1.0.0-win-x64-Setup.exe', tmpDir)?.sizeBytes,
      Buffer.byteLength(winSetupBytes)
    );
    assert.equal(resolveSafeReleasePath('nonexistent.zip', tmpDir), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildReleaseCatalog keeps win-x64 and win-arm64 visible with kind=unavailable when releases dir is empty', () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classmesh-releases-empty-'));
  try {
    const catalog = buildReleaseCatalog(emptyDir, '1.0.0');
    const byId = new Map(catalog.items.map((item) => [item.id, item]));
    assert.equal(byId.get('android')?.kind, 'unavailable');
    assert.equal(byId.get('win-x64')?.kind, 'unavailable');
    assert.equal(byId.get('win-x64')?.downloadUrl, null);
    assert.equal(byId.get('win-arm64')?.kind, 'unavailable');
    assert.equal(byId.get('win-arm64')?.downloadUrl, null);
    assert.equal(byId.get('mac-arm64')?.kind, 'unavailable');
    assert.equal(byId.get('mac-arm64')?.downloadUrl, null);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});
