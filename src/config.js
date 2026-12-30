'use strict';

const path = require('node:path');

function loadConfig(overrides = {}) {
  const rootDir = overrides.rootDir || path.resolve(__dirname, '..');
  const dataDir = overrides.dataDir || process.env.AMS_DATA_DIR || path.join(rootDir, 'data');
  const uploadsDir = overrides.uploadsDir || process.env.AMS_UPLOADS_DIR || path.join(dataDir, 'uploads');
  const dbPath = overrides.dbPath || process.env.AMS_DB_PATH || path.join(dataDir, 'ams_sp_pln.db');

  return {
    port: Number(overrides.port ?? process.env.PORT ?? 3000),
    host: overrides.host || process.env.HOST || '127.0.0.1',
    rootDir,
    dataDir,
    uploadsDir,
    dbPath,
    publicDir: path.join(rootDir, 'public'),
    sessionCookieName: 'ams_sp_pln_session',
    sessionTtlMs: 24 * 60 * 60 * 1000, // 24 hours
    maxUploadBytes: 10 * 1024 * 1024, // 10 MB
    allowedMimeTypes: new Set([
      'application/pdf',
      'image/png',
      'image/jpeg',
      'image/webp',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]),
    allowedExtensions: new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.doc', '.docx']),
  };
}

module.exports = { loadConfig };
