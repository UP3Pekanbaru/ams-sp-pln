'use strict';

const crypto = require('node:crypto');
const { sendJson, sendError, readJsonBody, buildCsv, logAudit } = require('../utils/http');
const { parseRequestPayload, saveUploadedFile } = require('../utils/multipart');
const { extractYear } = require('../utils/letterNumber');
const { sanitizeRichHtml } = require('../utils/sanitizeHtml');
const { getOrgForUnit } = require('../utils/orgUnits');

const VALID_STATUSES = new Set(['Draft', 'Menunggu Persetujuan', 'Disetujui', 'Diarsipkan']);
const APPROVED_STATUSES = new Set(['Disetujui', 'Diarsipkan']);
const VALID_SIGN_MODES = new Set(['manual', 'digital']);

function getNextNotulenNo(db, meetingDate) {
  const year = extractYear(meetingDate);
  const prefix = `NOT-${year}-`;
  const row = db.prepare(`
    SELECT notulen_no FROM notulen_rapat
    WHERE notulen_no LIKE ?
    ORDER BY id DESC LIMIT 1
  `).get(`${prefix}%`);

  let nextNum = 1;
  if (row && row.notulen_no) {
    const tail = Number(row.notulen_no.slice(prefix.length));
    if (!Number.isNaN(tail)) nextNum = tail + 1;
  }
  while (db.prepare('SELECT 1 FROM notulen_rapat WHERE notulen_no = ?').get(`${prefix}${String(nextNum).padStart(4, '0')}`)) {
    nextNum += 1;
  }
  return `${prefix}${String(nextNum).padStart(4, '0')}`;
}

function makeNotulenToken(year) {
  return `SPPLN-NOT-${year}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function buildFilter(query, user) {
  const isSuper = user.role === 'super_admin';
  const conditions = isSuper ? [] : ['n.unit_code = ?'];
  const params = isSuper ? [] : [user.unit_code || 'DPC-UP3PKU'];
  if (query.q) {
    const like = `%${query.q.trim()}%`;
    conditions.push('(n.notulen_no LIKE ? OR n.meeting_title LIKE ? OR n.agenda LIKE ? OR n.meeting_place LIKE ?)');
    params.push(like, like, like, like);
  }
  if (query.status) {
    conditions.push('n.status = ?');
    params.push(query.status);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { whereSql, params };
}

function handleListNotulen(req, res, ctx, query) {
  const { whereSql, params } = buildFilter(query, ctx.user);
  const items = ctx.db.prepare(`
    SELECT n.*,
           cu.full_name AS created_by_name,
           au.full_name AS approved_by_name,
           (SELECT COUNT(*) FROM notulen_photos np WHERE np.notulen_id = n.id) AS photo_count
    FROM notulen_rapat n
    LEFT JOIN users cu ON cu.id = n.created_by
    LEFT JOIN users au ON au.id = n.approved_by
    ${whereSql}
    ORDER BY n.meeting_date DESC, n.id DESC
  `).all(...params);

  sendJson(res, 200, { items });
}

function handleExportNotulen(req, res, ctx, query) {
  const { whereSql, params } = buildFilter(query, ctx.user);
  const rows = ctx.db.prepare(`
    SELECT n.notulen_no, n.meeting_title, n.meeting_date, n.meeting_time, n.meeting_place, n.agenda, n.presenter, n.note_taker, n.status
    FROM notulen_rapat n
    ${whereSql}
    ORDER BY n.meeting_date DESC, n.id DESC
  `).all(...params);

  const csv = buildCsv(
    ['No. Notulen', 'Judul Rapat', 'Tanggal', 'Waktu', 'Tempat', 'Agenda', 'Presenter', 'Notulis', 'Status'],
    rows.map((r) => [
      r.notulen_no,
      r.meeting_title,
      r.meeting_date,
      r.meeting_time,
      r.meeting_place,
      r.agenda,
      r.presenter,
      r.note_taker,
      r.status,
    ])
  );

  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="daftar-notulen-rapat-sp-pln.csv"',
  });
  res.end(csv);
}

function handleGetNotulen(req, res, ctx, id) {
  const item = ctx.db.prepare(`
    SELECT n.*,
           cu.full_name AS created_by_name,
           au.full_name AS approved_by_name
    FROM notulen_rapat n
    LEFT JOIN users cu ON cu.id = n.created_by
    LEFT JOIN users au ON au.id = n.approved_by
    WHERE n.id = ?
  `).get(id);

  if (!item || (ctx.user.role !== 'super_admin' && item.unit_code !== (ctx.user.unit_code || 'DPC-UP3PKU'))) {
    return sendError(res, 404, 'Notulen rapat tidak ditemukan.');
  }

  const photos = ctx.db.prepare(`
    SELECT np.id, np.file_id, np.caption, np.sort_order, f.original_name AS file_name
    FROM notulen_photos np
    JOIN files f ON f.id = np.file_id
    WHERE np.notulen_id = ?
    ORDER BY np.sort_order ASC, np.id ASC
  `).all(id);

  const org = getOrgForUnit(ctx.db, item.unit_code);
  sendJson(res, 200, { item, photos, org });
}

function savePhotos(db, config, notulenId, uploadedFiles, userId) {
  if (!uploadedFiles || uploadedFiles.length === 0) return;
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM notulen_photos WHERE notulen_id = ?').get(notulenId).m;
  let order = maxOrder + 1;
  for (const uf of uploadedFiles) {
    const fileId = saveUploadedFile(db, config, uf, userId);
    if (fileId) {
      db.prepare('INSERT INTO notulen_photos (notulen_id, file_id, caption, sort_order) VALUES (?, ?, ?, ?)')
        .run(notulenId, fileId, '', order++);
    }
  }
}

async function handleCreateNotulen(req, res, ctx) {
  const { fields, fileArrays } = await parseRequestPayload(req, ctx.config);

  const meetingTitle = String(fields.meeting_title || '').trim();
  const meetingDate = String(fields.meeting_date || new Date().toISOString().slice(0, 10)).trim();
  const meetingTime = String(fields.meeting_time || '09.00 WIB – selesai').trim();
  const meetingPlace = String(fields.meeting_place || '').trim();
  const attendees = String(fields.attendees || '').trim();
  const noteTaker = String(fields.note_taker || 'Biro Kesekretariatan').trim();
  const agenda = String(fields.agenda || '').trim();
  const presenter = String(fields.presenter || '').trim();
  const discussion = sanitizeRichHtml(fields.discussion || '');

  if (!meetingTitle || !meetingDate || !meetingPlace || !agenda || !discussion) {
    return sendError(res, 400, 'Judul rapat, tanggal, tempat, agenda, dan pembahasan wajib diisi.');
  }

  const status = 'Menunggu Persetujuan';

  const ttdMode = 'manual';
  const capMode = 'manual';
  if (fields.ttd_mode === 'digital' || fields.cap_mode === 'digital') {
    return sendError(res, 400, 'TTD Digital dan Cap Digital hanya dapat dipilih setelah notulen disetujui.');
  }

  const notulenNo = getNextNotulenNo(ctx.db, meetingDate);
  const now = new Date().toISOString();
  const unitCode = ctx.user.unit_code || 'DPC-UP3PKU';
  const approvedBy = null;
  const approvedAt = '';
  const digitalSignToken = '';

  const result = ctx.db.prepare(`
    INSERT INTO notulen_rapat (
      notulen_no, unit_code, meeting_title, meeting_date, meeting_time, meeting_place,
      attendees, note_taker, agenda, presenter, discussion,
      status, ttd_mode, cap_mode, digital_sign_token,
      created_by, approved_by, approved_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    notulenNo,
    unitCode,
    meetingTitle,
    meetingDate,
    meetingTime,
    meetingPlace,
    attendees,
    noteTaker,
    agenda,
    presenter,
    discussion,
    status,
    ttdMode,
    capMode,
    digitalSignToken,
    ctx.user.id,
    approvedBy,
    approvedAt,
    now,
    now
  );

  const id = Number(result.lastInsertRowid);
  const photoFiles = fileArrays?.photos || [];
  savePhotos(ctx.db, ctx.config, id, photoFiles, ctx.user.id);

  logAudit(ctx.db, ctx.user, 'CREATE', 'notulen_rapat', id, `Buat notulen ${notulenNo}: ${meetingTitle}`);
  const created = ctx.db.prepare('SELECT * FROM notulen_rapat WHERE id = ?').get(id);
  sendJson(res, 201, { item: created });
}

async function handleUpdateNotulen(req, res, ctx, id) {
  const existing = ctx.db.prepare('SELECT * FROM notulen_rapat WHERE id = ?').get(id);
  if (!existing || (ctx.user.role !== 'super_admin' && existing.unit_code !== (ctx.user.unit_code || 'DPC-UP3PKU'))) {
    return sendError(res, 404, 'Notulen rapat tidak ditemukan.');
  }
  if (APPROVED_STATUSES.has(existing.status)) {
    return sendError(res, 403, 'Notulen yang sudah disetujui/terbit tidak dapat diedit lagi kecuali dikembalikan oleh Super Admin.');
  }

  const { fields, fileArrays } = await parseRequestPayload(req, ctx.config);

  const meetingTitle = String(fields.meeting_title ?? existing.meeting_title).trim();
  const meetingDate = String(fields.meeting_date ?? existing.meeting_date).trim();
  const meetingTime = String(fields.meeting_time ?? existing.meeting_time).trim();
  const meetingPlace = String(fields.meeting_place ?? existing.meeting_place).trim();
  const attendees = String(fields.attendees ?? existing.attendees).trim();
  const noteTaker = String(fields.note_taker ?? existing.note_taker).trim();
  const agenda = String(fields.agenda ?? existing.agenda).trim();
  const presenter = String(fields.presenter ?? existing.presenter).trim();
  const discussion = sanitizeRichHtml(fields.discussion ?? existing.discussion);

  if (!meetingTitle || !meetingDate || !meetingPlace || !agenda || !discussion) {
    return sendError(res, 400, 'Judul rapat, tanggal, tempat, agenda, dan pembahasan wajib diisi.');
  }

  let status = existing.status;
  let approvedBy = existing.approved_by;
  let approvedAt = existing.approved_at;
  let digitalSignToken = existing.digital_sign_token || '';
  const now = new Date().toISOString();
  const year = extractYear(meetingDate);

  if (fields.status && VALID_STATUSES.has(fields.status) && fields.status !== existing.status) {
    if (APPROVED_STATUSES.has(fields.status) && (ctx.user.role !== 'pimpinan' || ctx.user.unit_code !== existing.unit_code)) {
      return sendError(res, 403, 'Hanya Ketua unit masing-masing yang dapat menyetujui notulen.');
    }
    status = fields.status;
    if (APPROVED_STATUSES.has(status) && !approvedAt) {
      approvedBy = ctx.user.id;
      approvedAt = now;
      if (!digitalSignToken) digitalSignToken = makeNotulenToken(year);
    }
  }

  let ttdMode = existing.ttd_mode || 'manual';
  let capMode = existing.cap_mode || 'manual';
  if (!APPROVED_STATUSES.has(status)) {
    if (fields.ttd_mode === 'digital' || fields.cap_mode === 'digital') {
      return sendError(res, 400, 'TTD Digital dan Cap Digital hanya dapat dipilih setelah notulen disetujui.');
    }
    ttdMode = 'manual';
    capMode = 'manual';
  } else {
    if (fields.ttd_mode && VALID_SIGN_MODES.has(fields.ttd_mode)) {
      ttdMode = fields.ttd_mode;
      capMode = fields.cap_mode && VALID_SIGN_MODES.has(fields.cap_mode) ? fields.cap_mode : ttdMode;
    } else if (fields.cap_mode && VALID_SIGN_MODES.has(fields.cap_mode)) {
      capMode = fields.cap_mode;
    }
  }

  ctx.db.prepare(`
    UPDATE notulen_rapat
    SET meeting_title = ?, meeting_date = ?, meeting_time = ?, meeting_place = ?,
        attendees = ?, note_taker = ?, agenda = ?, presenter = ?, discussion = ?,
        status = ?, ttd_mode = ?, cap_mode = ?, digital_sign_token = ?,
        approved_by = ?, approved_at = ?, updated_at = ?
    WHERE id = ?
  `).run(
    meetingTitle,
    meetingDate,
    meetingTime,
    meetingPlace,
    attendees,
    noteTaker,
    agenda,
    presenter,
    discussion,
    status,
    ttdMode,
    capMode,
    digitalSignToken,
    approvedBy,
    approvedAt,
    now,
    id
  );

  const photoFiles = fileArrays?.photos || [];
  savePhotos(ctx.db, ctx.config, id, photoFiles, ctx.user.id);

  logAudit(ctx.db, ctx.user, 'UPDATE', 'notulen_rapat', id, `Perbarui notulen ${existing.notulen_no}`);
  const updated = ctx.db.prepare('SELECT * FROM notulen_rapat WHERE id = ?').get(id);
  sendJson(res, 200, { item: updated });
}

async function handleNotulenStatus(req, res, ctx, id) {
  const existing = ctx.db.prepare('SELECT * FROM notulen_rapat WHERE id = ?').get(id);
  if (!existing || (ctx.user.role !== 'super_admin' && existing.unit_code !== (ctx.user.unit_code || 'DPC-UP3PKU'))) {
    return sendError(res, 404, 'Notulen rapat tidak ditemukan.');
  }

  const body = await readJsonBody(req);
  const nextStatus = String(body.status || '').trim();
  if (!VALID_STATUSES.has(nextStatus)) {
    return sendError(res, 400, 'Status notulen tidak valid.');
  }

  if (APPROVED_STATUSES.has(existing.status) && !APPROVED_STATUSES.has(nextStatus)) {
    if (ctx.user.role !== 'super_admin') {
      return sendError(res, 403, 'Notulen yang sudah disetujui hanya dapat dikembalikan ke belum disetujui oleh Super Admin.');
    }
  }

  if (APPROVED_STATUSES.has(nextStatus) && !APPROVED_STATUSES.has(existing.status)) {
    if (ctx.user.role !== 'pimpinan' || ctx.user.unit_code !== existing.unit_code) {
      return sendError(res, 403, 'Hanya Ketua unit masing-masing yang dapat menyetujui notulen.');
    }
  }

  const now = new Date().toISOString();
  const year = extractYear(existing.meeting_date);
  const approvedBy = APPROVED_STATUSES.has(nextStatus) ? (existing.approved_by || ctx.user.id) : null;
  const approvedAt = APPROVED_STATUSES.has(nextStatus) ? (existing.approved_at || now) : '';
  const digitalSignToken = APPROVED_STATUSES.has(nextStatus)
    ? (existing.digital_sign_token || makeNotulenToken(year))
    : '';

  let ttdMode = existing.ttd_mode || 'manual';
  let capMode = existing.cap_mode || 'manual';
  if (!APPROVED_STATUSES.has(nextStatus)) {
    ttdMode = 'manual';
    capMode = 'manual';
  } else {
    if (body.ttd_mode && VALID_SIGN_MODES.has(body.ttd_mode)) {
      ttdMode = body.ttd_mode;
      capMode = body.cap_mode && VALID_SIGN_MODES.has(body.cap_mode) ? body.cap_mode : ttdMode;
    } else if (body.cap_mode && VALID_SIGN_MODES.has(body.cap_mode)) {
      capMode = body.cap_mode;
    }
  }

  ctx.db.prepare(`
    UPDATE notulen_rapat
    SET status = ?, approved_by = ?, approved_at = ?, digital_sign_token = ?, ttd_mode = ?, cap_mode = ?, updated_at = ?
    WHERE id = ?
  `).run(nextStatus, approvedBy, approvedAt, digitalSignToken, ttdMode, capMode, now, id);

  logAudit(ctx.db, ctx.user, 'STATUS', 'notulen_rapat', id, `Status ${existing.notulen_no} -> ${nextStatus}`);
  const updated = ctx.db.prepare('SELECT * FROM notulen_rapat WHERE id = ?').get(id);
  sendJson(res, 200, { item: updated });
}

async function handleNotulenSignatureOptions(req, res, ctx, id) {
  const existing = ctx.db.prepare('SELECT * FROM notulen_rapat WHERE id = ?').get(id);
  if (!existing || existing.unit_code !== (ctx.user.unit_code || 'DPC-UP3PKU')) {
    return sendError(res, 404, 'Notulen rapat tidak ditemukan.');
  }
  if (!APPROVED_STATUSES.has(existing.status)) {
    return sendError(res, 400, 'Mode TTD dan Cap hanya dapat dipilih setelah notulen disetujui.');
  }
  if (ctx.user.role !== 'pimpinan' || ctx.user.unit_code !== existing.unit_code) {
    return sendError(res, 403, 'Hanya Ketua unit masing-masing yang dapat mengubah mode TTD notulen.');
  }

  const body = await readJsonBody(req);
  const ttdMode = body.ttd_mode !== undefined ? String(body.ttd_mode) : existing.ttd_mode;
  const capMode = body.cap_mode !== undefined ? String(body.cap_mode) : ttdMode;
  if (!VALID_SIGN_MODES.has(ttdMode) || !VALID_SIGN_MODES.has(capMode)) {
    return sendError(res, 400, 'Mode TTD/Cap harus bernilai "manual" atau "digital".');
  }

  const now = new Date().toISOString();
  const digitalSignToken = existing.digital_sign_token || makeNotulenToken(extractYear(existing.meeting_date));

  ctx.db.prepare(`
    UPDATE notulen_rapat
    SET ttd_mode = ?, cap_mode = ?, digital_sign_token = ?, updated_at = ?
    WHERE id = ?
  `).run(ttdMode, capMode, digitalSignToken, now, id);

  const updated = ctx.db.prepare('SELECT * FROM notulen_rapat WHERE id = ?').get(id);
  sendJson(res, 200, { item: updated });
}

function handleDeleteNotulenPhoto(req, res, ctx, notulenId, photoId) {
  const row = ctx.db.prepare('SELECT id FROM notulen_photos WHERE id = ? AND notulen_id = ?').get(photoId, notulenId);
  if (!row) {
    return sendError(res, 404, 'Foto dokumentasi tidak ditemukan.');
  }
  ctx.db.prepare('DELETE FROM notulen_photos WHERE id = ?').run(photoId);
  sendJson(res, 200, { ok: true });
}

function handleDeleteNotulen(req, res, ctx, id) {
  const existing = ctx.db.prepare('SELECT * FROM notulen_rapat WHERE id = ?').get(id);
  if (!existing || (ctx.user.role !== 'super_admin' && existing.unit_code !== (ctx.user.unit_code || 'DPC-UP3PKU'))) {
    return sendError(res, 404, 'Notulen rapat tidak ditemukan.');
  }
  if (APPROVED_STATUSES.has(existing.status) && ctx.user.role !== 'super_admin') {
    return sendError(res, 403, 'Notulen yang sudah disetujui hanya dapat dihapus atau dikembalikan oleh Super Admin.');
  }
  if (ctx.user.role !== 'admin' && ctx.user.role !== 'pimpinan' && ctx.user.role !== 'super_admin') {
    return sendError(res, 403, 'Hanya Ketua, Admin, atau Super Admin yang dapat menghapus notulen rapat.');
  }
  ctx.db.prepare('DELETE FROM notulen_rapat WHERE id = ?').run(id);
  logAudit(ctx.db, ctx.user, 'DELETE', 'notulen_rapat', id, `Hapus notulen ${existing.notulen_no}`);
  sendJson(res, 200, { ok: true });
}

module.exports = {
  handleListNotulen,
  handleExportNotulen,
  handleGetNotulen,
  handleCreateNotulen,
  handleUpdateNotulen,
  handleNotulenStatus,
  handleNotulenSignatureOptions,
  handleDeleteNotulenPhoto,
  handleDeleteNotulen,
};
