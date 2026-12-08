const fs = require('node:fs');
const path = require('node:path');

/**
 * Resolves a safe, non-colliding file path inside the user's Downloads folder
 * so Electron saves downloaded resources automatically without prompting "Save As".
 */
function resolveUniqueDownloadPath(downloadsDir, rawFilename, existsFn = fs.existsSync) {
  const base = path
    .basename(String(rawFilename || ''))
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .trim();

  const safeName =
    base && base !== '.' && base !== '..' ? base.slice(0, 180) : 'fichier-classmesh';

  const ext = path.extname(safeName);
  const stem = ext ? safeName.slice(0, safeName.length - ext.length) : safeName;

  const directPath = path.join(downloadsDir, safeName);
  if (!existsFn(directPath)) {
    return directPath;
  }

  for (let i = 1; i <= 9999; i++) {
    const numbered = `${stem} (${i})${ext}`;
    const candidate = path.join(downloadsDir, numbered);
    if (!existsFn(candidate)) {
      return candidate;
    }
  }

  return path.join(downloadsDir, `${stem}-${Date.now()}${ext}`);
}

module.exports = {
  resolveUniqueDownloadPath,
};
