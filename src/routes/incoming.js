'use strict';

const { sendJson, sendError, buildCsv, logAudit } = require('../utils/http');
const { parseRequestPayload, saveUploadedFile } = require('../utils/multipart');
const { getNextIncomingAgendaNo } = require('../utils/letterNumber');
const { getOrgForUnit, canReceiveIncomingDirectly } = require('../utils/orgUnits');

const VALID_PRIORITIES = new Set(['Biasa', 'Penting', 'Segera', 'Rahasia']);
const VALID_STATUSES = new Set(['Diterima', 'Didisposisikan', 'Diproses', 'Selesai', 'Diarsipkan']);

function buildIncomingFilter(query, user) {
  const isSuper = user.role === 'super_admin';
  const conditions = isSuper ? [] : ['sm.unit_code = ?'];
  const params = isSuper ? [] : [user.unit_code || 'DPC-UP3PKU'];
  if (isSuper && query.unit_code) {
    conditions.push('sm.unit_code = ?');
    params.push(String(query.unit_code).trim().toUpperCase());
  }
  if (!canReceiveIncomingDirectly(user)) {
    conditions.push('EXISTS (SELECT 1 FROM disposisi d WHERE d.incoming_id = sm.id AND d.to_user_id = ?)');
    params.push(user.id);
  }

  if (query.q) {
    const like = `%${query.q.trim()}%`;
    conditions.push('(sm.agenda_no LIKE ? OR sm.letter_no LIKE ? OR sm.sender LIKE ? OR sm.subject LIKE ?)');
    params.push(like, like, like, like);
  }
  if (query.priority) {
    conditions.push('sm.priority = ?');
    params.push(query.priority);
  }
  if (query.status) {
    conditions.push('sm.status = ?');
    params.push(query.status);
  }
  if (query.category) {
    conditions.push('sm.category = ?');
    params.push(query.category);
  }
  if (query.fromDate) {
    conditions.push('sm.received_date >= ?');
    params.push(query.fromDate);
  }
  if (query.toDate) {
    conditions.push('sm.received_date <= ?');
    params.push(query.toDate);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { whereSql, params };
}

function handleListIncoming(req, res, ctx, query) {
  const { whereSql, params } = buildIncomingFilter(query, ctx.user);
  const rows = ctx.db.prepare(`
    SELECT
      sm.*,
      f.original_name AS file_name,
      f.size_bytes AS file_size,
      u.full_name AS created_by_name,
      (SELECT COUNT(*) FROM disposisi d WHERE d.incoming_id = sm.id) AS disposition_count
    FROM surat_masuk sm
    LEFT JOIN files f ON f.id = sm.file_id
    LEFT JOIN users u ON u.id = sm.created_by
    ${whereSql}
    ORDER BY sm.received_date DESC, sm.id DESC
  `).all(...params);

  sendJson(res, 200, { items: rows });
}

function handleExportIncoming(req, res, ctx, query) {
  const { whereSql, params } = buildIncomingFilter(query, ctx.user);
  const rows = ctx.db.prepare(`
    SELECT sm.agenda_no, sm.letter_no, sm.letter_date, sm.received_date, sm.sender, sm.subject, sm.category, sm.priority, sm.status, sm.summary
    FROM surat_masuk sm
    ${whereSql}
    ORDER BY sm.received_date DESC, sm.id DESC
  `).all(...params);

  const csv = buildCsv(
    ['No. Agenda', 'Nomor Surat Asal', 'Tanggal Surat', 'Tanggal Diterima', 'Pengirim', 'Perihal', 'Kategori', 'Sifat', 'Status', 'Ringkasan'],
    rows.map((r) => [
      r.agenda_no,
      r.letter_no,
      r.letter_date,
      r.received_date,
      r.sender,
      r.subject,
      r.category,
      r.priority,
      r.status,
      r.summary,
    ])
  );

  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="agenda-surat-masuk-sp-pln.csv"',
  });
  res.end(csv);
}

function handleGetIncoming(req, res, ctx, id) {
  const unitCode = ctx.user.unit_code || 'DPC-UP3PKU';
  const item = ctx.db.prepare(`
    SELECT sm.*, f.original_name AS file_name, f.mime_type AS file_mime, f.size_bytes AS file_size,
           u.full_name AS created_by_name
    FROM surat_masuk sm
    LEFT JOIN files f ON f.id = sm.file_id
    LEFT JOIN users u ON u.id = sm.created_by
    WHERE sm.id = ?
  `).get(id);

  if (!item || (ctx.user.role !== 'super_admin' && item.unit_code !== unitCode)) {
    return sendError(res, 404, 'Surat masuk tidak ditemukan.');
  }

  if (!canReceiveIncomingDirectly(ctx.user)) {
    const hasDisp = ctx.db.prepare('SELECT 1 FROM disposisi WHERE incoming_id = ? AND to_user_id = ?').get(id, ctx.user.id);
    if (!hasDisp) {
      return sendError(res, 403, 'Surat masuk hanya dapat diakses oleh Ketua, Sekretariatan, atau penerima disposisi.');
    }
  }

  if (item.source_outgoing_id && item.is_read === 0) {
    ctx.db.prepare('UPDATE surat_masuk SET is_read = 1 WHERE id = ?').run(id);
    item.is_read = 1;
  }

  let digitalLetter = null;
  let senderOrg = null;
  if (item.source_outgoing_id) {
    digitalLetter = ctx.db.prepare(`
      SELECT sk.*, f.original_name AS file_name, f.mime_type AS file_mime, f.size_bytes AS file_size,
             cu.full_name AS created_by_name, au.full_name AS approved_by_name
      FROM surat_keluar sk
      LEFT JOIN files f ON f.id = sk.file_id
      LEFT JOIN users cu ON cu.id = sk.created_by
      LEFT JOIN users au ON au.id = sk.approved_by
      WHERE sk.id = ?
    `).get(item.source_outgoing_id);
    if (digitalLetter) {
      senderOrg = getOrgForUnit(ctx.db, digitalLetter.unit_code);
    }
  }

  const dispositions = ctx.db.prepare(`
    SELECT d.*,
           fu.full_name AS from_user_name, fu.jabatan AS from_user_jabatan,
           tu.full_name AS to_user_name, tu.jabatan AS to_user_jabatan
    FROM disposisi d
    LEFT JOIN users fu ON fu.id = d.from_user_id
    LEFT JOIN users tu ON tu.id = d.to_user_id
    WHERE d.incoming_id = ?
    ORDER BY d.id DESC
  `).all(id);

  sendJson(res, 200, { item, dispositions, digital_letter: digitalLetter, sender_org: senderOrg });
}

async function handleCreateIncoming(req, res, ctx) {
  if (!canReceiveIncomingDirectly(ctx.user)) {
    return sendError(res, 403, 'Hanya Ketua atau Sekretariatan yang dapat mencatat surat masuk.');
  }
  const { fields, files } = await parseRequestPayload(req, ctx.config);

  const letterNo = String(fields.letter_no || '').trim();
  const letterDate = String(fields.letter_date || '').trim();
  const receivedDate = String(fields.received_date || new Date().toISOString().slice(0, 10)).trim();
  const sender = String(fields.sender || '').trim();
  const subject = String(fields.subject || '').trim();
  const category = String(fields.category || 'Umum').trim() || 'Umum';
  const priority = VALID_PRIORITIES.has(fields.priority) ? fields.priority : 'Biasa';
  const summary = String(fields.summary || '').trim();

  if (!letterNo || !letterDate || !sender || !subject) {
    return sendError(res, 400, 'Nomor surat asal, tanggal surat, pengirim, dan perihal wajib diisi.');
  }

  const fileId = files.attachment
    ? saveUploadedFile(ctx.db, ctx.config, files.attachment, ctx.user.id)
    : null;

  const agendaNo = getNextIncomingAgendaNo(ctx.db, receivedDate);
  const now = new Date().toISOString();

  const unitCode = ctx.user.unit_code || 'DPC-UP3PKU';
  const result = ctx.db.prepare(`
    INSERT INTO surat_masuk (
      agenda_no, letter_no, letter_date, received_date, sender, subject,
      category, priority, status, summary, file_id, created_by, unit_code, is_read, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Diterima', ?, ?, ?, ?, 1, ?, ?)
  `).run(
    agendaNo,
    letterNo,
    letterDate,
    receivedDate,
    sender,
    subject,
    category,
    priority,
    summary,
    fileId,
    ctx.user.id,
    unitCode,
    now,
    now
  );

  const id = Number(result.lastInsertRowid);
  logAudit(ctx.db, ctx.user, 'CREATE', 'surat_masuk', id, `Catat surat masuk ${agendaNo}: ${subject}`);

  const created = ctx.db.prepare('SELECT * FROM surat_masuk WHERE id = ?').get(id);
  sendJson(res, 201, { item: created });
}

async function handleUpdateIncoming(req, res, ctx, id) {
  if (!canReceiveIncomingDirectly(ctx.user)) {
    return sendError(res, 403, 'Hanya Ketua atau Sekretariatan yang dapat mengubah data surat masuk.');
  }
  const existing = ctx.db.prepare('SELECT * FROM surat_masuk WHERE id = ?').get(id);
  if (!existing || (ctx.user.role !== 'super_admin' && existing.unit_code !== (ctx.user.unit_code || 'DPC-UP3PKU'))) {
    return sendError(res, 404, 'Surat masuk tidak ditemukan.');
  }

  const { fields, files } = await parseRequestPayload(req, ctx.config);
  const letterNo = String(fields.letter_no ?? existing.letter_no).trim();
  const letterDate = String(fields.letter_date ?? existing.letter_date).trim();
  const receivedDate = String(fields.received_date ?? existing.received_date).trim();
  const sender = String(fields.sender ?? existing.sender).trim();
  const subject = String(fields.subject ?? existing.subject).trim();
  const category = String(fields.category ?? existing.category).trim() || 'Umum';
  const priority = fields.priority !== undefined
    ? (VALID_PRIORITIES.has(fields.priority) ? fields.priority : existing.priority)
    : existing.priority;
  const status = fields.status !== undefined
    ? (VALID_STATUSES.has(fields.status) ? fields.status : existing.status)
    : existing.status;
  const summary = String(fields.summary ?? existing.summary).trim();

  if (!letterNo || !letterDate || !sender || !subject) {
    return sendError(res, 400, 'Nomor surat asal, tanggal surat, pengirim, dan perihal wajib diisi.');
  }

  let fileId = existing.file_id;
  if (files.attachment) {
    fileId = saveUploadedFile(ctx.db, ctx.config, files.attachment, ctx.user.id);
  }

  ctx.db.prepare(`
    UPDATE surat_masuk
    SET letter_no = ?, letter_date = ?, received_date = ?, sender = ?, subject = ?,
        category = ?, priority = ?, status = ?, summary = ?, file_id = ?, updated_at = ?
    WHERE id = ?
  `).run(
    letterNo,
    letterDate,
    receivedDate,
    sender,
    subject,
    category,
    priority,
    status,
    summary,
    fileId,
    new Date().toISOString(),
    id
  );

  logAudit(ctx.db, ctx.user, 'UPDATE', 'surat_masuk', id, `Perbarui surat masuk ${existing.agenda_no}`);
  const updated = ctx.db.prepare('SELECT * FROM surat_masuk WHERE id = ?').get(id);
  sendJson(res, 200, { item: updated });
}

function handleDeleteIncoming(req, res, ctx, id) {
  if (ctx.user.role !== 'super_admin') {
    return sendError(res, 403, 'Hanya Super Admin yang dapat menghapus data surat masuk.');
  }
  const existing = ctx.db.prepare('SELECT * FROM surat_masuk WHERE id = ?').get(id);
  if (!existing) {
    return sendError(res, 404, 'Surat masuk tidak ditemukan.');
  }

  ctx.db.prepare('DELETE FROM surat_masuk WHERE id = ?').run(id);
  logAudit(ctx.db, ctx.user, 'DELETE', 'surat_masuk', id, `Hapus surat masuk ${existing.agenda_no}`);
  sendJson(res, 200, { ok: true });
}

module.exports = {
  handleListIncoming,
  handleExportIncoming,
  handleGetIncoming,
  handleCreateIncoming,
  handleUpdateIncoming,
  handleDeleteIncoming,
};
