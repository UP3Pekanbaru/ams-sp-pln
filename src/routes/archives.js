'use strict';

const { sendJson, sendError, logAudit } = require('../utils/http');
const { parseRequestPayload, saveUploadedFile } = require('../utils/multipart');
const { extractYear } = require('../utils/letterNumber');

const VALID_SCOPES = new Set(['semua_unit', 'unit_sendiri']);

function getNextArchiveNo(db, docDate) {
  const year = extractYear(docDate || new Date().toISOString().slice(0, 10));
  const prefix = `ARS-${year}-`;
  const row = db.prepare(`
    SELECT archive_no FROM arsip_dokumen
    WHERE archive_no LIKE ?
    ORDER BY id DESC LIMIT 1
  `).get(`${prefix}%`);

  let nextNum = 1;
  if (row && row.archive_no) {
    const tail = Number(row.archive_no.slice(prefix.length));
    if (!Number.isNaN(tail)) nextNum = tail + 1;
  }
  while (db.prepare('SELECT 1 FROM arsip_dokumen WHERE archive_no = ?').get(`${prefix}${String(nextNum).padStart(4, '0')}`)) {
    nextNum += 1;
  }
  return `${prefix}${String(nextNum).padStart(4, '0')}`;
}

function canModifyArchive(user, archive) {
  if (!user || !archive) return false;
  if (user.role === 'super_admin') return true;
  if (archive.uploaded_by && archive.uploaded_by === user.id) return true;
  return (user.role === 'pimpinan' || user.role === 'admin') && (user.unit_code || 'DPC-UP3PKU') === archive.unit_code;
}

function handleListArchives(req, res, ctx, query) {
  const isSuper = ctx.user.role === 'super_admin';
  const unitCode = ctx.user.unit_code || 'DPC-UP3PKU';
  const conditions = isSuper ? [] : ["(a.scope = 'semua_unit' OR a.unit_code = ?)"];
  const params = isSuper ? [] : [unitCode];

  if (query.q) {
    const like = `%${query.q.trim()}%`;
    conditions.push('(a.archive_no LIKE ? OR a.title LIKE ? OR a.doc_number LIKE ? OR a.issuer LIKE ? OR a.description LIKE ?)');
    params.push(like, like, like, like, like);
  }
  if (query.category) {
    conditions.push('a.category = ?');
    params.push(query.category);
  }
  if (query.scope && VALID_SCOPES.has(query.scope)) {
    conditions.push('a.scope = ?');
    params.push(query.scope);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const items = ctx.db.prepare(`
    SELECT a.*,
           f.original_name AS file_name,
           f.mime_type AS file_mime,
           f.size_bytes AS file_size,
           u.full_name AS uploaded_by_name,
           u.jabatan AS uploaded_by_jabatan,
           ou.short_label AS unit_label
    FROM arsip_dokumen a
    JOIN files f ON f.id = a.file_id
    LEFT JOIN users u ON u.id = a.uploaded_by
    LEFT JOIN org_units ou ON ou.unit_code = a.unit_code
    ${whereSql}
    ORDER BY a.doc_date DESC, a.id DESC
  `).all(...params);

  sendJson(res, 200, { items });
}

async function handleCreateArchive(req, res, ctx) {
  const { fields, files } = await parseRequestPayload(req, ctx.config);
  const uploadFile = files.file || files.attachment;

  const title = String(fields.title || '').trim();
  const category = String(fields.category || 'Surat Keputusan (SK)').trim() || 'Surat Keputusan (SK)';
  const docNumber = String(fields.doc_number || '').trim();
  const docDate = String(fields.doc_date || new Date().toISOString().slice(0, 10)).trim();
  const issuer = String(fields.issuer || '').trim();
  const scope = VALID_SCOPES.has(fields.scope) ? fields.scope : 'semua_unit';
  const description = String(fields.description || '').trim();

  if (!title) {
    return sendError(res, 400, 'Judul berkas arsip wajib diisi.');
  }
  if (!uploadFile) {
    return sendError(res, 400, 'File berkas (PDF, gambar, atau DOC/DOCX) wajib diunggah.');
  }

  const fileId = saveUploadedFile(ctx.db, ctx.config, uploadFile, ctx.user.id);
  const archiveNo = getNextArchiveNo(ctx.db, docDate);
  const unitCode = ctx.user.unit_code || 'DPC-UP3PKU';
  const now = new Date().toISOString();

  const result = ctx.db.prepare(`
    INSERT INTO arsip_dokumen (
      archive_no, title, category, doc_number, doc_date, issuer, scope, unit_code, description,
      file_id, uploaded_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    archiveNo,
    title,
    category,
    docNumber,
    docDate,
    issuer,
    scope,
    unitCode,
    description,
    fileId,
    ctx.user.id,
    now,
    now
  );

  const id = Number(result.lastInsertRowid);
  logAudit(ctx.db, ctx.user, 'CREATE', 'arsip_dokumen', id, `Arsipkan berkas ${archiveNo}: ${title} (${category})`);

  const created = ctx.db.prepare(`
    SELECT a.*, f.original_name AS file_name, f.mime_type AS file_mime, f.size_bytes AS file_size
    FROM arsip_dokumen a
    JOIN files f ON f.id = a.file_id
    WHERE a.id = ?
  `).get(id);
  sendJson(res, 201, { item: created });
}

async function handleUpdateArchive(req, res, ctx, id) {
  const existing = ctx.db.prepare('SELECT * FROM arsip_dokumen WHERE id = ?').get(id);
  if (!existing) {
    return sendError(res, 404, 'Berkas arsip tidak ditemukan.');
  }
  if (!canModifyArchive(ctx.user, existing)) {
    return sendError(res, 403, 'Anda tidak memiliki izin mengubah berkas arsip ini.');
  }

  const { fields, files } = await parseRequestPayload(req, ctx.config);
  const uploadFile = files.file || files.attachment;

  const title = String(fields.title ?? existing.title).trim();
  const category = String(fields.category ?? existing.category).trim() || existing.category;
  const docNumber = String(fields.doc_number ?? existing.doc_number).trim();
  const docDate = String(fields.doc_date ?? existing.doc_date).trim();
  const issuer = String(fields.issuer ?? existing.issuer).trim();
  const scope = fields.scope !== undefined && VALID_SCOPES.has(fields.scope) ? fields.scope : existing.scope;
  const description = String(fields.description ?? existing.description).trim();

  if (!title) {
    return sendError(res, 400, 'Judul berkas arsip wajib diisi.');
  }

  let fileId = existing.file_id;
  if (uploadFile) {
    fileId = saveUploadedFile(ctx.db, ctx.config, uploadFile, ctx.user.id);
  }

  const now = new Date().toISOString();
  ctx.db.prepare(`
    UPDATE arsip_dokumen
    SET title = ?, category = ?, doc_number = ?, doc_date = ?, issuer = ?, scope = ?, description = ?, file_id = ?, updated_at = ?
    WHERE id = ?
  `).run(title, category, docNumber, docDate, issuer, scope, description, fileId, now, id);

  logAudit(ctx.db, ctx.user, 'UPDATE', 'arsip_dokumen', id, `Perbarui arsip ${existing.archive_no}: ${title}`);
  const updated = ctx.db.prepare(`
    SELECT a.*, f.original_name AS file_name, f.mime_type AS file_mime, f.size_bytes AS file_size
    FROM arsip_dokumen a
    JOIN files f ON f.id = a.file_id
    WHERE a.id = ?
  `).get(id);
  sendJson(res, 200, { item: updated });
}

function handleDeleteArchive(req, res, ctx, id) {
  const existing = ctx.db.prepare('SELECT * FROM arsip_dokumen WHERE id = ?').get(id);
  if (!existing) {
    return sendError(res, 404, 'Berkas arsip tidak ditemukan.');
  }
  if (!canModifyArchive(ctx.user, existing)) {
    return sendError(res, 403, 'Hanya pengunggah, Ketua/Admin unit pengunggah, atau Super Admin yang dapat menghapus berkas arsip ini.');
  }

  ctx.db.prepare('DELETE FROM arsip_dokumen WHERE id = ?').run(id);
  logAudit(ctx.db, ctx.user, 'DELETE', 'arsip_dokumen', id, `Hapus arsip ${existing.archive_no}: ${existing.title}`);
  sendJson(res, 200, { ok: true });
}

module.exports = {
  handleListArchives,
  handleCreateArchive,
  handleUpdateArchive,
  handleDeleteArchive,
};
