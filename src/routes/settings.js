'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { sendJson, sendError, readJsonBody, logAudit } = require('../utils/http');
const { parseRequestPayload, saveUploadedFile } = require('../utils/multipart');
const { getOrgForUnit } = require('../utils/orgUnits');

function handleGetSettings(req, res, ctx) {
  const org = getOrgForUnit(ctx.db, ctx.user?.unit_code);
  sendJson(res, 200, { org });
}

async function handleUpdateSettings(req, res, ctx) {
  if (ctx.user.role !== 'admin' && ctx.user.role !== 'super_admin') {
    return sendError(res, 403, 'Hanya Admin atau Super Admin yang dapat mengubah pengaturan kop surat organisasi.');
  }

  const existing = ctx.db.prepare('SELECT * FROM org_settings WHERE id = 1').get();
  const body = await readJsonBody(req);

  const orgName = String(body.org_name ?? existing.org_name).trim();
  const orgLevel = String(body.org_level ?? existing.org_level).trim();
  const unitName = String(body.unit_name ?? existing.unit_name ?? '').trim();
  const unitCode = String(body.unit_code ?? existing.unit_code).trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  const letterNoFormat = String(body.letter_no_format ?? existing.letter_no_format ?? '{SEQ}/{UNIT}/SP-PLN/{ROMAN}/{YEAR}').trim();
  const address = String(body.address ?? existing.address).trim();
  const phone = String(body.phone ?? existing.phone).trim();
  const email = String(body.email ?? existing.email).trim();
  const website = String(body.website ?? existing.website).trim();
  const city = String(body.city ?? existing.city).trim();
  const ketuaName = String(body.ketua_name ?? existing.ketua_name).trim();
  const ketuaTitle = String(body.ketua_title ?? existing.ketua_title).trim();
  const ketuaNip = String(body.ketua_nip ?? existing.ketua_nip).trim();
  const sekretarisName = String(body.sekretaris_name ?? existing.sekretaris_name).trim();
  const sekretarisTitle = String(body.sekretaris_title ?? existing.sekretaris_title).trim();
  const sekretarisNip = String(body.sekretaris_nip ?? existing.sekretaris_nip).trim();
  const defaultSignerMode = body.default_signer_mode === 'dual' ? 'dual' : 'single';

  if (!orgName || !orgLevel || !unitCode || !address) {
    return sendError(res, 400, 'Nama organisasi, tingkatan, kode unit, dan alamat wajib diisi.');
  }

  const now = new Date().toISOString();
  ctx.db.prepare(`
    UPDATE org_settings
    SET org_name = ?, org_level = ?, unit_name = ?, unit_code = ?, letter_no_format = ?,
        address = ?, phone = ?, email = ?, website = ?, city = ?,
        ketua_name = ?, ketua_title = ?, ketua_nip = ?,
        sekretaris_name = ?, sekretaris_title = ?, sekretaris_nip = ?,
        default_signer_mode = ?, updated_at = ?
    WHERE id = 1
  `).run(
    orgName, orgLevel, unitName, unitCode, letterNoFormat,
    address, phone, email, website, city,
    ketuaName, ketuaTitle, ketuaNip,
    sekretarisName, sekretarisTitle, sekretarisNip,
    defaultSignerMode, now
  );

  logAudit(ctx.db, ctx.user, 'UPDATE', 'org_settings', 1, `Perbarui profil organisasi (${unitCode})`);
  ctx.db.prepare(`
    UPDATE org_units
    SET org_level = ?, org_name = ?, unit_name = ?, address = ?, city = ?, ketua_title = ?, ketua_name = ?
    WHERE unit_code = ?
  `).run(orgLevel, orgName, unitName, address, city, ketuaTitle, ketuaName, unitCode);
  const updated = getOrgForUnit(ctx.db, ctx.user?.unit_code || unitCode);
  sendJson(res, 200, { org: updated });
}

async function handleUploadOrgAsset(req, res, ctx) {
  if (ctx.user.role !== 'admin' && ctx.user.role !== 'pimpinan' && ctx.user.role !== 'super_admin') {
    return sendError(res, 403, 'Hanya Admin, Super Admin, atau Pimpinan yang dapat mengunggah TTD/Cap digital organisasi.');
  }

  const contentType = (req.headers['content-type'] || '').toLowerCase();
  let assetType = '';
  let fileId = null;

  if (contentType.startsWith('multipart/form-data')) {
    const { fields, files } = await parseRequestPayload(req, ctx.config);
    assetType = String(fields.asset_type || '').trim();
    if (!files.file) {
      return sendError(res, 400, 'Berkas gambar tidak ditemukan.');
    }
    fileId = saveUploadedFile(ctx.db, ctx.config, files.file, ctx.user.id);
  } else {
    // Support PNG data URL from in-browser signature pad
    const body = await readJsonBody(req);
    assetType = String(body.asset_type || '').trim();
    const dataUrl = String(body.data_url || '').trim();
    const match = dataUrl.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      return sendError(res, 400, 'Format gambar tidak valid.');
    }
    const ext = `.${match[1] === 'jpeg' ? 'jpg' : match[1]}`;
    const buf = Buffer.from(match[2], 'base64');
    fileId = saveUploadedFile(
      ctx.db,
      ctx.config,
      {
        originalName: `${assetType}-${Date.now()}${ext}`,
        mimeType: `image/${match[1]}`,
        buffer: buf,
      },
      ctx.user.id
    );
  }

  const colMap = {
    signature: 'signature_file_id',
    stamp: 'stamp_file_id',
    logo_right: 'logo_right_file_id',
  };
  const col = colMap[assetType];
  if (!col) {
    return sendError(res, 400, 'Jenis aset harus signature, stamp, atau logo_right.');
  }

  ctx.db.prepare(`UPDATE org_settings SET ${col} = ?, updated_at = ? WHERE id = 1`)
    .run(fileId, new Date().toISOString());

  logAudit(ctx.db, ctx.user, 'UPLOAD_ASSET', 'org_settings', 1, `Unggah aset ${assetType} (file #${fileId})`);
  const org = ctx.db.prepare('SELECT * FROM org_settings WHERE id = 1').get();
  sendJson(res, 200, { org, file_id: fileId });
}

function handleDeleteOrgAsset(req, res, ctx, assetType) {
  if (ctx.user.role !== 'admin' && ctx.user.role !== 'pimpinan' && ctx.user.role !== 'super_admin') {
    return sendError(res, 403, 'Hanya Admin, Super Admin, atau Pimpinan yang dapat menghapus aset ini.');
  }
  const colMap = {
    signature: 'signature_file_id',
    stamp: 'stamp_file_id',
    logo_right: 'logo_right_file_id',
  };
  const col = colMap[assetType];
  if (!col) {
    return sendError(res, 400, 'Jenis aset tidak dikenal.');
  }

  ctx.db.prepare(`UPDATE org_settings SET ${col} = NULL, updated_at = ? WHERE id = 1`)
    .run(new Date().toISOString());

  logAudit(ctx.db, ctx.user, 'DELETE_ASSET', 'org_settings', 1, `Hapus aset ${assetType}`);
  const org = ctx.db.prepare('SELECT * FROM org_settings WHERE id = 1').get();
  sendJson(res, 200, { org });
}

function handleAuditLogs(req, res, ctx, query) {
  const limit = Math.min(200, Math.max(10, Number(query.limit) || 60));
  const conditions = [];
  const params = [];
  if (query.entity_type) {
    conditions.push('entity_type = ?');
    params.push(query.entity_type);
  }
  if (query.entity_id) {
    conditions.push('entity_id = ?');
    params.push(Number(query.entity_id));
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit);

  const items = ctx.db.prepare(`
    SELECT * FROM audit_logs
    ${whereSql}
    ORDER BY id DESC
    LIMIT ?
  `).all(...params);
  sendJson(res, 200, { items });
}

function handleGetFile(req, res, ctx, fileId) {
  const file = ctx.db.prepare('SELECT * FROM files WHERE id = ?').get(fileId);
  if (!file) {
    return sendError(res, 404, 'File lampiran tidak ditemukan.');
  }
  const fullPath = path.join(ctx.config.uploadsDir, file.stored_name);
  if (!fs.existsSync(fullPath)) {
    return sendError(res, 404, 'Berkas fisik tidak ditemukan di penyimpanan.');
  }

  const data = fs.readFileSync(fullPath);
  const inlineTypes = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
  const disposition = inlineTypes.has(file.mime_type) ? 'inline' : 'attachment';

  res.writeHead(200, {
    'Content-Type': file.mime_type,
    'Content-Length': data.length,
    'Content-Disposition': `${disposition}; filename="${file.original_name}"`,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
}

module.exports = {
  handleGetSettings,
  handleUpdateSettings,
  handleUploadOrgAsset,
  handleDeleteOrgAsset,
  handleAuditLogs,
  handleGetFile,
};
