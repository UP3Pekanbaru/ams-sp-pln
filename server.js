'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { loadConfig } = require('./src/config');
const { initDatabase } = require('./src/db');
const { parseCookies, getSessionUser } = require('./src/auth');
const { sendError } = require('./src/utils/http');
const { getOrgForUnit } = require('./src/utils/orgUnits');

const { handleLogin, handleLogout, handleMe, handleChangePassword } = require('./src/routes/auth');
const { handleDashboard } = require('./src/routes/dashboard');
const {
  handleListIncoming,
  handleExportIncoming,
  handleGetIncoming,
  handleCreateIncoming,
  handleUpdateIncoming,
  handleDeleteIncoming,
} = require('./src/routes/incoming');
const {
  handleListDispositions,
  handleCreateDisposition,
  handleUpdateDisposition,
} = require('./src/routes/dispositions');
const {
  handleListOutgoing,
  handleNextNumber,
  handleExportOutgoing,
  handleGetOutgoing,
  handleCreateOutgoing,
  handleUpdateOutgoing,
  handleOutgoingStatus,
  handleOutgoingSignatureOptions,
  handleDeleteOutgoing,
} = require('./src/routes/outgoing');
const { handleListTemplates, handleCreateTemplate } = require('./src/routes/templates');
const {
  handleDirectoryUsers,
  handleListUsers,
  handleCreateUser,
  handleUpdateUser,
} = require('./src/routes/users');
const {
  handleGetSettings,
  handleUpdateSettings,
  handleUploadOrgAsset,
  handleDeleteOrgAsset,
  handleAuditLogs,
  handleGetFile,
} = require('./src/routes/settings');
const {
  handleListNotulen,
  handleExportNotulen,
  handleGetNotulen,
  handleCreateNotulen,
  handleUpdateNotulen,
  handleNotulenStatus,
  handleNotulenSignatureOptions,
  handleDeleteNotulenPhoto,
  handleDeleteNotulen,
} = require('./src/routes/notulen');
const {
  handleListArchives,
  handleCreateArchive,
  handleUpdateArchive,
  handleDeleteArchive,
} = require('./src/routes/archives');

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function serveStaticFile(req, res, config, pathname) {
  const relPath = pathname === '/' ? '/index.html' : pathname;
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  let targetPath = path.join(config.publicDir, safePath);

  if (!targetPath.startsWith(config.publicDir)) {
    return sendError(res, 403, 'Forbidden');
  }

  if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
    // SPA fallback for non-API routes without file extension
    if (!path.extname(pathname)) {
      targetPath = path.join(config.publicDir, 'index.html');
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
  }

  const ext = path.extname(targetPath).toLowerCase();
  const mime = MIME_MAP[ext] || 'application/octet-stream';
  const content = fs.readFileSync(targetPath);
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': content.length,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(content);
}

function createApp(overrides = {}) {
  const config = loadConfig(overrides);
  const db = initDatabase(config);

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = parsedUrl.pathname;
      const method = req.method.toUpperCase();
      const query = Object.fromEntries(parsedUrl.searchParams.entries());

      if (!pathname.startsWith('/api/')) {
        if (method !== 'GET' && method !== 'HEAD') {
          return sendError(res, 405, 'Method Not Allowed');
        }
        return serveStaticFile(req, res, config, pathname);
      }

      const cookies = parseCookies(req.headers.cookie);
      const sessionToken = cookies[config.sessionCookieName] || null;
      const user = getSessionUser(db, sessionToken);
      const ctx = { db, config, user, sessionToken };

      // Public Auth endpoints
      if (pathname === '/api/auth/login' && method === 'POST') {
        return await handleLogin(req, res, ctx);
      }
      if (pathname === '/api/auth/logout' && method === 'POST') {
        return await handleLogout(req, res, ctx);
      }
      if (pathname === '/api/health' && method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', app: 'AMS SP PLN' }));
        return;
      }
      if (pathname === '/api/verify' && method === 'GET') {
        const token = String(query.token || '').trim();
        if (!token) {
          return sendError(res, 400, 'Token verifikasi wajib disertakan.');
        }
        const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
        const host = req.headers.host || `${config.host}:${config.port}`;
        const verifyUrl = `${proto}://${host}/verify?token=${encodeURIComponent(token)}`;

        const sk = db.prepare(`
          SELECT sk.letter_no, sk.letter_date, sk.unit_code, sk.subject, sk.recipient, sk.signer_right_title, sk.signer_right_name,
                 sk.status, sk.approved_at, sk.digital_sign_token,
                 au.full_name AS approved_by_name, au.jabatan AS approved_by_jabatan
          FROM surat_keluar sk
          LEFT JOIN users au ON au.id = sk.approved_by
          WHERE sk.digital_sign_token = ? AND sk.status IN ('Disetujui', 'Terkirim', 'Diarsipkan')
        `).get(token);
        if (sk) {
          const org = getOrgForUnit(db, sk.unit_code);
          const jabatanPengirim = sk.approved_by_jabatan || `${sk.signer_right_title || 'KETUA'} ${org.short_label || sk.unit_code}`;
          const unitPengirim = `${org.org_level || ''} ${org.org_name || 'SERIKAT PEKERJA PT PLN (PERSERO)'}${org.unit_name ? ` — ${org.unit_name}` : ''}`.trim();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({
            valid: true,
            doc_type: 'Surat Keluar',
            doc_no: sk.letter_no,
            doc_date: sk.letter_date,
            subject: sk.subject,
            recipient: sk.recipient,
            signer_title: sk.signer_right_title,
            signer_name: sk.signer_right_name || sk.approved_by_name || org.ketua_name || '',
            jabatan_pengirim: jabatanPengirim,
            unit_pengirim: unitPengirim,
            verify_url: verifyUrl,
            status: sk.status,
            approved_at: sk.approved_at,
            approved_by_name: sk.approved_by_name,
            token: sk.digital_sign_token,
            org,
          }));
          return;
        }
        const notu = db.prepare(`
          SELECT n.notulen_no, n.unit_code, n.meeting_title, n.meeting_date, n.agenda, n.status, n.approved_at,
                 n.digital_sign_token, au.full_name AS approved_by_name, au.jabatan AS approved_by_jabatan
          FROM notulen_rapat n
          LEFT JOIN users au ON au.id = n.approved_by
          WHERE n.digital_sign_token = ? AND n.status IN ('Disetujui', 'Diarsipkan')
        `).get(token);
        if (notu) {
          const org = getOrgForUnit(db, notu.unit_code);
          const jabatanPengirim = notu.approved_by_jabatan || `KETUA ${org.short_label || notu.unit_code}`;
          const unitPengirim = `${org.org_level || ''} ${org.org_name || 'SERIKAT PEKERJA PT PLN (PERSERO)'}${org.unit_name ? ` — ${org.unit_name}` : ''}`.trim();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({
            valid: true,
            doc_type: 'Notulen Rapat',
            doc_no: notu.notulen_no,
            doc_date: notu.meeting_date,
            subject: `${notu.meeting_title} — ${notu.agenda}`,
            recipient: '-',
            signer_title: 'KETUA',
            signer_name: notu.approved_by_name || org.ketua_name || '',
            jabatan_pengirim: jabatanPengirim,
            unit_pengirim: unitPengirim,
            verify_url: verifyUrl,
            status: notu.status,
            approved_at: notu.approved_at,
            approved_by_name: notu.approved_by_name,
            token: notu.digital_sign_token,
            org,
          }));
          return;
        }
        return sendError(res, 404, 'Dokumen dengan kode verifikasi ini tidak ditemukan atau belum disetujui.');
      }

      // All other /api/* endpoints require valid login session
      if (!user) {
        return sendError(res, 401, 'Autentikasi diperlukan. Silakan login terlebih dahulu.');
      }

      if (pathname === '/api/auth/me' && method === 'GET') {
        return handleMe(req, res, ctx);
      }
      if (pathname === '/api/auth/change-password' && method === 'POST') {
        return await handleChangePassword(req, res, ctx);
      }

      if (pathname === '/api/dashboard' && method === 'GET') {
        return handleDashboard(req, res, ctx);
      }

      // Incoming letters
      if (pathname === '/api/incoming' && method === 'GET') {
        return handleListIncoming(req, res, ctx, query);
      }
      if (pathname === '/api/incoming/export' && method === 'GET') {
        return handleExportIncoming(req, res, ctx, query);
      }
      if (pathname === '/api/incoming' && method === 'POST') {
        return await handleCreateIncoming(req, res, ctx);
      }
      const incomingMatch = pathname.match(/^\/api\/incoming\/(\d+)$/);
      if (incomingMatch) {
        const id = Number(incomingMatch[1]);
        if (method === 'GET') return handleGetIncoming(req, res, ctx, id);
        if (method === 'PUT') return await handleUpdateIncoming(req, res, ctx, id);
        if (method === 'DELETE') return handleDeleteIncoming(req, res, ctx, id);
      }

      // Dispositions
      if (pathname === '/api/dispositions' && method === 'GET') {
        return handleListDispositions(req, res, ctx, query);
      }
      if (pathname === '/api/dispositions' && method === 'POST') {
        return await handleCreateDisposition(req, res, ctx);
      }
      const dispMatch = pathname.match(/^\/api\/dispositions\/(\d+)$/);
      if (dispMatch && method === 'PUT') {
        return await handleUpdateDisposition(req, res, ctx, Number(dispMatch[1]));
      }

      // Outgoing letters
      if (pathname === '/api/outgoing' && method === 'GET') {
        return handleListOutgoing(req, res, ctx, query);
      }
      if (pathname === '/api/outgoing/next-number' && method === 'GET') {
        return handleNextNumber(req, res, ctx, query);
      }
      if (pathname === '/api/outgoing/export' && method === 'GET') {
        return handleExportOutgoing(req, res, ctx, query);
      }
      if (pathname === '/api/outgoing' && method === 'POST') {
        return await handleCreateOutgoing(req, res, ctx);
      }
      const outgoingStatusMatch = pathname.match(/^\/api\/outgoing\/(\d+)\/status$/);
      if (outgoingStatusMatch && method === 'POST') {
        return await handleOutgoingStatus(req, res, ctx, Number(outgoingStatusMatch[1]));
      }
      const outgoingSignMatch = pathname.match(/^\/api\/outgoing\/(\d+)\/signature-options$/);
      if (outgoingSignMatch && method === 'POST') {
        return await handleOutgoingSignatureOptions(req, res, ctx, Number(outgoingSignMatch[1]));
      }
      const outgoingMatch = pathname.match(/^\/api\/outgoing\/(\d+)$/);
      if (outgoingMatch) {
        const id = Number(outgoingMatch[1]);
        if (method === 'GET') return handleGetOutgoing(req, res, ctx, id);
        if (method === 'PUT') return await handleUpdateOutgoing(req, res, ctx, id);
        if (method === 'DELETE') return handleDeleteOutgoing(req, res, ctx, id);
      }

      // Notulen Rapat
      if (pathname === '/api/notulen' && method === 'GET') {
        return handleListNotulen(req, res, ctx, query);
      }
      if (pathname === '/api/notulen/export' && method === 'GET') {
        return handleExportNotulen(req, res, ctx, query);
      }
      if (pathname === '/api/notulen' && method === 'POST') {
        return await handleCreateNotulen(req, res, ctx);
      }
      const notulenPhotoMatch = pathname.match(/^\/api\/notulen\/(\d+)\/photos\/(\d+)$/);
      if (notulenPhotoMatch && method === 'DELETE') {
        return handleDeleteNotulenPhoto(req, res, ctx, Number(notulenPhotoMatch[1]), Number(notulenPhotoMatch[2]));
      }
      const notulenStatusMatch = pathname.match(/^\/api\/notulen\/(\d+)\/status$/);
      if (notulenStatusMatch && method === 'POST') {
        return await handleNotulenStatus(req, res, ctx, Number(notulenStatusMatch[1]));
      }
      const notulenSignMatch = pathname.match(/^\/api\/notulen\/(\d+)\/signature-options$/);
      if (notulenSignMatch && method === 'POST') {
        return await handleNotulenSignatureOptions(req, res, ctx, Number(notulenSignMatch[1]));
      }
      const notulenMatch = pathname.match(/^\/api\/notulen\/(\d+)$/);
      if (notulenMatch) {
        const id = Number(notulenMatch[1]);
        if (method === 'GET') return handleGetNotulen(req, res, ctx, id);
        if (method === 'PUT') return await handleUpdateNotulen(req, res, ctx, id);
        if (method === 'DELETE') return handleDeleteNotulen(req, res, ctx, id);
      }

      // Arsip Berkas Penting
      if (pathname === '/api/archives' && method === 'GET') {
        return handleListArchives(req, res, ctx, query);
      }
      if (pathname === '/api/archives' && method === 'POST') {
        return await handleCreateArchive(req, res, ctx);
      }
      const archiveMatch = pathname.match(/^\/api\/archives\/(\d+)$/);
      if (archiveMatch) {
        const id = Number(archiveMatch[1]);
        if (method === 'PUT') return await handleUpdateArchive(req, res, ctx, id);
        if (method === 'DELETE') return handleDeleteArchive(req, res, ctx, id);
      }

      // Templates
      if (pathname === '/api/templates' && method === 'GET') {
        return handleListTemplates(req, res, ctx);
      }
      if (pathname === '/api/templates' && method === 'POST') {
        return await handleCreateTemplate(req, res, ctx);
      }

      // Users
      if (pathname === '/api/users/directory' && method === 'GET') {
        return handleDirectoryUsers(req, res, ctx);
      }
      if (pathname === '/api/users' && method === 'GET') {
        return handleListUsers(req, res, ctx);
      }
      if (pathname === '/api/users' && method === 'POST') {
        return await handleCreateUser(req, res, ctx);
      }
      const userMatch = pathname.match(/^\/api\/users\/(\d+)$/);
      if (userMatch && method === 'PUT') {
        return await handleUpdateUser(req, res, ctx, Number(userMatch[1]));
      }

      // Settings, Assets, Audit & Files
      if (pathname === '/api/settings' && method === 'GET') {
        return handleGetSettings(req, res, ctx);
      }
      if (pathname === '/api/settings' && method === 'PUT') {
        return await handleUpdateSettings(req, res, ctx);
      }
      if (pathname === '/api/settings/assets' && method === 'POST') {
        return await handleUploadOrgAsset(req, res, ctx);
      }
      const assetDelMatch = pathname.match(/^\/api\/settings\/assets\/(signature|stamp|logo_right)$/);
      if (assetDelMatch && method === 'DELETE') {
        return handleDeleteOrgAsset(req, res, ctx, assetDelMatch[1]);
      }
      if (pathname === '/api/audit-logs' && method === 'GET') {
        return handleAuditLogs(req, res, ctx, query);
      }
      const fileMatch = pathname.match(/^\/api\/files\/(\d+)$/);
      if (fileMatch && method === 'GET') {
        return handleGetFile(req, res, ctx, Number(fileMatch[1]));
      }

      return sendError(res, 404, 'Endpoint tidak ditemukan.');
    } catch (err) {
      const status = err.statusCode || 500;
      const message = status >= 500 ? 'Terjadi kesalahan internal pada server.' : err.message;
      if (status >= 500) {
        console.error('[Server Error]', err);
      }
      return sendError(res, status, message);
    }
  });

  function close() {
    return new Promise((resolve) => {
      server.close(() => {
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve();
      });
    });
  }

  return { server, db, config, close };
}

if (require.main === module) {
  const { server, config, close } = createApp();
  server.listen(config.port, config.host, () => {
    console.log(`AMS SP PLN server berjalan di http://${config.host}:${config.port}`);
  });

  process.on('SIGINT', async () => {
    await close();
    process.exit(0);
  });
  process.on('SIGTERM', async () => {
    await close();
    process.exit(0);
  });
}

module.exports = { createApp };
