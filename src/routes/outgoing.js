'use strict';

const crypto = require('node:crypto');
const { sendJson, sendError, readJsonBody, buildCsv, logAudit } = require('../utils/http');
const { parseRequestPayload, saveUploadedFile } = require('../utils/multipart');
const { getNextOutgoingDetails, extractYear } = require('../utils/letterNumber');
const { sanitizeRichHtml } = require('../utils/sanitizeHtml');
const {
  APPROVED_STATUSES,
  getOrgForUnit,
  parseRecipientUnits,
  syncOutgoingToInternalRecipients,
} = require('../utils/orgUnits');

const VALID_PRIORITIES = new Set(['Biasa', 'Penting', 'Segera', 'Rahasia']);
const VALID_STATUSES = new Set(['Draft', 'Menunggu Persetujuan', 'Disetujui', 'Terkirim', 'Diarsipkan']);
const VALID_SIGN_MODES = new Set(['manual', 'digital']);
const VALID_SIGNER_MODES = new Set(['single', 'dual']);

function makeSignToken(year) {
  return `SPPLN-${year}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function buildInternalRecipientText(db, unitCodes) {
  if (!Array.isArray(unitCodes) || unitCodes.length === 0) return '';
  const labels = unitCodes.map((code) => {
    const u = db.prepare('SELECT org_level, unit_name FROM org_units WHERE unit_code = ?').get(code);
    if (!u) return code;
    const prefix = u.org_level === 'DEWAN PIMPINAN DAERAH' ? 'Ketua DPD SP PLN' : 'Ketua DPC SP PLN';
    return `${prefix} ${u.unit_name}`;
  });
  if (labels.length === 1) return labels[0];
  return labels.map((lbl, idx) => `${idx + 1}. ${lbl}`).join('\n');
}

function buildOutgoingFilter(query, user) {
  const isSuper = user.role === 'super_admin';
  const conditions = isSuper ? [] : ['sk.unit_code = ?'];
  const params = isSuper ? [] : [user.unit_code || 'DPC-UP3PKU'];
  if (isSuper && query.unit_code) {
    conditions.push('sk.unit_code = ?');
    params.push(String(query.unit_code).trim().toUpperCase());
  }

  if (query.q) {
    const like = `%${query.q.trim()}%`;
    conditions.push('(sk.agenda_no LIKE ? OR sk.letter_no LIKE ? OR sk.recipient LIKE ? OR sk.subject LIKE ?)');
    params.push(like, like, like, like);
  }
  if (query.status) {
    conditions.push('sk.status = ?');
    params.push(query.status);
  }
  if (query.priority) {
    conditions.push('sk.priority = ?');
    params.push(query.priority);
  }
  if (query.category) {
    conditions.push('sk.category = ?');
    params.push(query.category);
  }
  if (query.classification_code) {
    conditions.push('sk.classification_code = ?');
    params.push(query.classification_code);
  }
  if (query.fromDate) {
    conditions.push('sk.letter_date >= ?');
    params.push(query.fromDate);
  }
  if (query.toDate) {
    conditions.push('sk.letter_date <= ?');
    params.push(query.toDate);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { whereSql, params };
}

function handleListOutgoing(req, res, ctx, query) {
  const { whereSql, params } = buildOutgoingFilter(query, ctx.user);
  const items = ctx.db.prepare(`
    SELECT sk.*,
           f.original_name AS file_name,
           f.size_bytes AS file_size,
           cu.full_name AS created_by_name,
           au.full_name AS approved_by_name
    FROM surat_keluar sk
    LEFT JOIN files f ON f.id = sk.file_id
    LEFT JOIN users cu ON cu.id = sk.created_by
    LEFT JOIN users au ON au.id = sk.approved_by
    ${whereSql}
    ORDER BY sk.letter_date DESC, sk.id DESC
  `).all(...params);

  sendJson(res, 200, { items });
}

function handleNextNumber(req, res, ctx, query) {
  const org = getOrgForUnit(ctx.db, ctx.user.unit_code);
  const letterDate = query.letter_date || new Date().toISOString().slice(0, 10);
  const unitCode = query.unit_code || ctx.user.unit_code || org.unit_code || 'DPC-UP3PKU';
  const classificationCode = query.classification_code || 'UMM';

  const details = getNextOutgoingDetails(
    ctx.db,
    letterDate,
    unitCode,
    classificationCode,
    org ? org.letter_no_format : undefined
  );
  sendJson(res, 200, details);
}

function handleExportOutgoing(req, res, ctx, query) {
  const { whereSql, params } = buildOutgoingFilter(query, ctx.user);
  const rows = ctx.db.prepare(`
    SELECT sk.agenda_no, sk.letter_no, sk.letter_date, sk.classification_code, sk.recipient, sk.subject, sk.category, sk.priority, sk.status, sk.ttd_mode, sk.cap_mode
    FROM surat_keluar sk
    ${whereSql}
    ORDER BY sk.letter_date DESC, sk.id DESC
  `).all(...params);

  const csv = buildCsv(
    ['No. Agenda', 'Nomor Surat', 'Tanggal Surat', 'Kode Klasifikasi', 'Tujuan / Penerima', 'Perihal', 'Kategori', 'Sifat', 'Status', 'Mode TTD', 'Mode Cap'],
    rows.map((r) => [
      r.agenda_no,
      r.letter_no,
      r.letter_date,
      r.classification_code,
      r.recipient,
      r.subject,
      r.category,
      r.priority,
      r.status,
      r.ttd_mode,
      r.cap_mode,
    ])
  );

  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="agenda-surat-keluar-sp-pln.csv"',
  });
  res.end(csv);
}

function handleGetOutgoing(req, res, ctx, id) {
  const item = ctx.db.prepare(`
    SELECT sk.*,
           f.original_name AS file_name, f.mime_type AS file_mime, f.size_bytes AS file_size,
           cu.full_name AS created_by_name,
           au.full_name AS approved_by_name
    FROM surat_keluar sk
    LEFT JOIN files f ON f.id = sk.file_id
    LEFT JOIN users cu ON cu.id = sk.created_by
    LEFT JOIN users au ON au.id = sk.approved_by
    WHERE sk.id = ?
  `).get(id);

  if (!item || (ctx.user.role !== 'super_admin' && item.unit_code !== (ctx.user.unit_code || 'DPC-UP3PKU'))) {
    return sendError(res, 404, 'Surat keluar tidak ditemukan.');
  }
  const org = getOrgForUnit(ctx.db, item.unit_code);
  sendJson(res, 200, { item, org });
}

async function handleCreateOutgoing(req, res, ctx) {
  const { fields, files } = await parseRequestPayload(req, ctx.config);
  const unitCode = String(ctx.user.unit_code || fields.unit_code || 'DPC-UP3PKU').trim().toUpperCase();
  const org = getOrgForUnit(ctx.db, unitCode);

  const letterDate = String(fields.letter_date || new Date().toISOString().slice(0, 10)).trim();
  const classificationCode = String(fields.classification_code || 'UMM').trim().toUpperCase();
  const recipientType = fields.recipient_type === 'internal' ? 'internal' : 'eksternal';
  const recipientUnits = recipientType === 'internal' ? parseRecipientUnits(fields.recipient_units) : [];
  let recipient = String(fields.recipient || '').trim();
  if (recipientType === 'internal') {
    if (recipientUnits.length === 0) {
      return sendError(res, 400, 'Pilih minimal satu Ketua DPD / Ketua DPC tujuan untuk penerima internal.');
    }
    if (!recipient) {
      recipient = buildInternalRecipientText(ctx.db, recipientUnits);
    }
  }
  const recipientAddress = String(fields.recipient_address || '').trim();
  const subject = String(fields.subject || '').trim();
  const category = String(fields.category || 'Umum').trim() || 'Umum';
  const priority = VALID_PRIORITIES.has(fields.priority) ? fields.priority : 'Biasa';
  const attachmentText = String(fields.attachment_text || '-').trim() || '-';
  const body = sanitizeRichHtml(fields.body || '');
  const tembusan = String(fields.tembusan || '').trim();
  const signerMode = VALID_SIGNER_MODES.has(fields.signer_mode)
    ? fields.signer_mode
    : (org?.default_signer_mode || 'single');

  if (!recipient || !subject || !body) {
    return sendError(res, 400, 'Tujuan surat, perihal, dan isi surat wajib diisi.');
  }

  const auto = getNextOutgoingDetails(
    ctx.db,
    letterDate,
    unitCode,
    classificationCode,
    org ? org.letter_no_format : undefined
  );
  const customLetterNo = String(fields.letter_no || '').trim();
  const letterNo = customLetterNo || auto.letterNo;

  if (ctx.db.prepare('SELECT 1 FROM surat_keluar WHERE letter_no = ?').get(letterNo)) {
    return sendError(res, 409, `Nomor surat "${letterNo}" sudah digunakan.`);
  }

  // Every newly created letter requires approval by the unit's Ketua before publishing
  const status = 'Menunggu Persetujuan';

  // Digital TTD and Cap are only allowed once approved
  const ttdMode = 'manual';
  const capMode = 'manual';
  if (fields.ttd_mode === 'digital' || fields.cap_mode === 'digital') {
    return sendError(res, 400, 'TTD Digital dan Cap Digital hanya dapat dipilih setelah surat disetujui.');
  }

  const fileId = files.attachment
    ? saveUploadedFile(ctx.db, ctx.config, files.attachment, ctx.user.id)
    : null;

  const signerLeftTitle = String(fields.signer_left_title ?? '').trim();
  const signerLeftName = String(fields.signer_left_name ?? '').trim();
  const signerLeftNip = String(fields.signer_left_nip ?? '').trim();
  const signerRightTitle = String(fields.signer_right_title ?? (org ? org.ketua_title : 'KETUA')).trim();
  const signerRightName = String(fields.signer_right_name ?? (org ? org.ketua_name : '')).trim();
  const signerRightNip = String(fields.signer_right_nip ?? (org ? org.ketua_nip : '')).trim();

  const now = new Date().toISOString();
  const year = extractYear(letterDate);
  const approvedBy = null;
  const approvedAt = '';
  const digitalSignToken = '';

  const result = ctx.db.prepare(`
    INSERT INTO surat_keluar (
      agenda_no, letter_no, seq_number, year, unit_code, classification_code,
      letter_date, recipient, recipient_address, recipient_type, recipient_units,
      subject, category, priority,
      attachment_text, body, tembusan,
      signer_mode, signer_left_title, signer_left_name, signer_left_nip,
      signer_right_title, signer_right_name, signer_right_nip,
      ttd_mode, cap_mode, digital_sign_token,
      status, file_id, created_by, approved_by, approved_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    auto.agendaNo,
    letterNo,
    auto.seqNumber,
    year,
    auto.unitCode,
    auto.classificationCode,
    letterDate,
    recipient,
    recipientAddress,
    recipientType,
    JSON.stringify(recipientUnits),
    subject,
    category,
    priority,
    attachmentText,
    body,
    tembusan,
    signerMode,
    signerLeftTitle,
    signerLeftName,
    signerLeftNip,
    signerRightTitle,
    signerRightName,
    signerRightNip,
    ttdMode,
    capMode,
    digitalSignToken,
    status,
    fileId,
    ctx.user.id,
    approvedBy,
    approvedAt,
    now,
    now
  );

  const id = Number(result.lastInsertRowid);
  logAudit(ctx.db, ctx.user, 'CREATE', 'surat_keluar', id, `Buat surat keluar ${letterNo}: ${subject}`);

  const created = ctx.db.prepare('SELECT * FROM surat_keluar WHERE id = ?').get(id);
  sendJson(res, 201, { item: created });
}

async function handleUpdateOutgoing(req, res, ctx, id) {
  const existing = ctx.db.prepare('SELECT * FROM surat_keluar WHERE id = ?').get(id);
  if (!existing || (ctx.user.role !== 'super_admin' && existing.unit_code !== (ctx.user.unit_code || 'DPC-UP3PKU'))) {
    return sendError(res, 404, 'Surat keluar tidak ditemukan.');
  }
  if (APPROVED_STATUSES.has(existing.status)) {
    return sendError(res, 403, 'Surat yang sudah disetujui/terbit tidak dapat diedit lagi. Gunakan Super Admin untuk mengembalikan status menjadi belum disetujui terlebih dahulu.');
  }

  const { fields, files } = await parseRequestPayload(req, ctx.config);

  const letterNo = String(fields.letter_no ?? existing.letter_no).trim();
  if (letterNo !== existing.letter_no) {
    const dup = ctx.db.prepare('SELECT id FROM surat_keluar WHERE letter_no = ? AND id != ?').get(letterNo, id);
    if (dup) {
      return sendError(res, 409, `Nomor surat "${letterNo}" sudah digunakan.`);
    }
  }

  const letterDate = String(fields.letter_date ?? existing.letter_date).trim();
  const classificationCode = String(fields.classification_code ?? existing.classification_code).trim().toUpperCase();
  const recipientType = fields.recipient_type !== undefined
    ? (fields.recipient_type === 'internal' ? 'internal' : 'eksternal')
    : (existing.recipient_type || 'eksternal');
  const recipientUnits = recipientType === 'internal'
    ? parseRecipientUnits(fields.recipient_units !== undefined ? fields.recipient_units : existing.recipient_units)
    : [];
  let recipient = String(fields.recipient ?? existing.recipient).trim();
  if (recipientType === 'internal') {
    if (recipientUnits.length === 0) {
      return sendError(res, 400, 'Pilih minimal satu Ketua DPD / Ketua DPC tujuan untuk penerima internal.');
    }
    if (!recipient) {
      recipient = buildInternalRecipientText(ctx.db, recipientUnits);
    }
  }
  const recipientAddress = String(fields.recipient_address ?? existing.recipient_address).trim();
  const subject = String(fields.subject ?? existing.subject).trim();
  const category = String(fields.category ?? existing.category).trim() || 'Umum';
  const priority = fields.priority !== undefined
    ? (VALID_PRIORITIES.has(fields.priority) ? fields.priority : existing.priority)
    : existing.priority;
  const attachmentText = String(fields.attachment_text ?? existing.attachment_text).trim() || '-';
  const body = sanitizeRichHtml(fields.body ?? existing.body);
  const tembusan = String(fields.tembusan ?? existing.tembusan).trim();
  const signerMode = fields.signer_mode && VALID_SIGNER_MODES.has(fields.signer_mode)
    ? fields.signer_mode
    : existing.signer_mode;

  if (!letterNo || !recipient || !subject || !body) {
    return sendError(res, 400, 'Nomor surat, tujuan, perihal, dan isi surat wajib diisi.');
  }

  let fileId = existing.file_id;
  if (files.attachment) {
    fileId = saveUploadedFile(ctx.db, ctx.config, files.attachment, ctx.user.id);
  }

  const signerLeftTitle = String(fields.signer_left_title ?? existing.signer_left_title).trim();
  const signerLeftName = String(fields.signer_left_name ?? existing.signer_left_name).trim();
  const signerLeftNip = String(fields.signer_left_nip ?? existing.signer_left_nip).trim();
  const signerRightTitle = String(fields.signer_right_title ?? existing.signer_right_title).trim();
  const signerRightName = String(fields.signer_right_name ?? existing.signer_right_name).trim();
  const signerRightNip = String(fields.signer_right_nip ?? existing.signer_right_nip).trim();

  let status = existing.status;
  let approvedBy = existing.approved_by;
  let approvedAt = existing.approved_at;
  let digitalSignToken = existing.digital_sign_token || '';
  const now = new Date().toISOString();
  const year = extractYear(letterDate);

  if (fields.status && VALID_STATUSES.has(fields.status) && fields.status !== existing.status) {
    if (APPROVED_STATUSES.has(fields.status) && (ctx.user.role !== 'pimpinan' || ctx.user.unit_code !== existing.unit_code)) {
      return sendError(res, 403, 'Hanya Ketua unit masing-masing yang dapat menyetujui surat keluar untuk terbit.');
    }
    status = fields.status;
    if (APPROVED_STATUSES.has(status) && !approvedAt) {
      approvedBy = ctx.user.id;
      approvedAt = now;
      if (!digitalSignToken) digitalSignToken = makeSignToken(year);
    }
  }

  let ttdMode = existing.ttd_mode || 'manual';
  let capMode = existing.cap_mode || 'manual';
  if (!APPROVED_STATUSES.has(status)) {
    if (fields.ttd_mode === 'digital' || fields.cap_mode === 'digital') {
      return sendError(res, 400, 'TTD Digital dan Cap Digital hanya dapat dipilih setelah surat disetujui.');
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
    UPDATE surat_keluar
    SET letter_no = ?, letter_date = ?, year = ?, classification_code = ?,
        recipient = ?, recipient_address = ?, recipient_type = ?, recipient_units = ?,
        subject = ?, category = ?, priority = ?,
        attachment_text = ?, body = ?, tembusan = ?,
        signer_mode = ?, signer_left_title = ?, signer_left_name = ?, signer_left_nip = ?,
        signer_right_title = ?, signer_right_name = ?, signer_right_nip = ?,
        ttd_mode = ?, cap_mode = ?, digital_sign_token = ?,
        status = ?, file_id = ?, approved_by = ?, approved_at = ?, updated_at = ?
    WHERE id = ?
  `).run(
    letterNo,
    letterDate,
    year,
    classificationCode,
    recipient,
    recipientAddress,
    recipientType,
    JSON.stringify(recipientUnits),
    subject,
    category,
    priority,
    attachmentText,
    body,
    tembusan,
    signerMode,
    signerLeftTitle,
    signerLeftName,
    signerLeftNip,
    signerRightTitle,
    signerRightName,
    signerRightNip,
    ttdMode,
    capMode,
    digitalSignToken,
    status,
    fileId,
    approvedBy,
    approvedAt,
    now,
    id
  );

  syncOutgoingToInternalRecipients(ctx.db, id);
  logAudit(ctx.db, ctx.user, 'UPDATE', 'surat_keluar', id, `Perbarui surat keluar ${letterNo}`);
  const updated = ctx.db.prepare('SELECT * FROM surat_keluar WHERE id = ?').get(id);
  sendJson(res, 200, { item: updated });
}

async function handleOutgoingStatus(req, res, ctx, id) {
  const existing = ctx.db.prepare('SELECT * FROM surat_keluar WHERE id = ?').get(id);
  if (!existing || (ctx.user.role !== 'super_admin' && existing.unit_code !== (ctx.user.unit_code || 'DPC-UP3PKU'))) {
    return sendError(res, 404, 'Surat keluar tidak ditemukan.');
  }

  const body = await readJsonBody(req);
  const nextStatus = String(body.status || '').trim();
  if (!VALID_STATUSES.has(nextStatus)) {
    return sendError(res, 400, 'Status surat keluar tidak valid.');
  }

  if (APPROVED_STATUSES.has(existing.status) && !APPROVED_STATUSES.has(nextStatus)) {
    if (ctx.user.role !== 'super_admin') {
      return sendError(res, 403, 'Surat yang sudah disetujui/terbit hanya dapat dikembalikan ke belum disetujui oleh Super Admin.');
    }
  }

  if (APPROVED_STATUSES.has(nextStatus) && !APPROVED_STATUSES.has(existing.status)) {
    if (ctx.user.role !== 'pimpinan' || ctx.user.unit_code !== existing.unit_code) {
      return sendError(res, 403, 'Hanya Ketua unit masing-masing yang dapat menyetujui surat keluar untuk terbit.');
    }
  }

  const now = new Date().toISOString();
  const approvedBy = APPROVED_STATUSES.has(nextStatus) ? (existing.approved_by || ctx.user.id) : null;
  const approvedAt = APPROVED_STATUSES.has(nextStatus) ? (existing.approved_at || now) : '';
  const digitalSignToken = APPROVED_STATUSES.has(nextStatus)
    ? (existing.digital_sign_token || makeSignToken(existing.year))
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
    UPDATE surat_keluar
    SET status = ?, approved_by = ?, approved_at = ?, digital_sign_token = ?, ttd_mode = ?, cap_mode = ?, updated_at = ?
    WHERE id = ?
  `).run(nextStatus, approvedBy, approvedAt, digitalSignToken, ttdMode, capMode, now, id);

  syncOutgoingToInternalRecipients(ctx.db, id);
  logAudit(ctx.db, ctx.user, 'STATUS', 'surat_keluar', id, `Status ${existing.letter_no} -> ${nextStatus} (TTD: ${ttdMode}, Cap: ${capMode})`);
  const updated = ctx.db.prepare('SELECT * FROM surat_keluar WHERE id = ?').get(id);
  sendJson(res, 200, { item: updated });
}

async function handleOutgoingSignatureOptions(req, res, ctx, id) {
  const existing = ctx.db.prepare('SELECT * FROM surat_keluar WHERE id = ?').get(id);
  if (!existing || existing.unit_code !== (ctx.user.unit_code || 'DPC-UP3PKU')) {
    return sendError(res, 404, 'Surat keluar tidak ditemukan.');
  }

  if (!APPROVED_STATUSES.has(existing.status)) {
    return sendError(res, 400, 'Pilihan TTD dan Cap (Manual/Digital) hanya tersedia setelah surat disetujui.');
  }
  if (ctx.user.role !== 'pimpinan' || ctx.user.unit_code !== existing.unit_code) {
    return sendError(res, 403, 'Hanya Ketua unit masing-masing yang dapat mengubah mode tanda tangan surat.');
  }

  const body = await readJsonBody(req);
  const ttdMode = body.ttd_mode !== undefined ? String(body.ttd_mode) : existing.ttd_mode;
  const capMode = body.cap_mode !== undefined ? String(body.cap_mode) : ttdMode;

  if (!VALID_SIGN_MODES.has(ttdMode) || !VALID_SIGN_MODES.has(capMode)) {
    return sendError(res, 400, 'Mode TTD/Cap harus bernilai "manual" atau "digital".');
  }

  const now = new Date().toISOString();
  const digitalSignToken = existing.digital_sign_token || makeSignToken(existing.year);

  ctx.db.prepare(`
    UPDATE surat_keluar
    SET ttd_mode = ?, cap_mode = ?, digital_sign_token = ?, updated_at = ?
    WHERE id = ?
  `).run(ttdMode, capMode, digitalSignToken, now, id);

  logAudit(ctx.db, ctx.user, 'SIGN_MODE', 'surat_keluar', id, `Opsi TTD=${ttdMode}, Cap=${capMode} untuk ${existing.letter_no}`);
  const updated = ctx.db.prepare('SELECT * FROM surat_keluar WHERE id = ?').get(id);
  sendJson(res, 200, { item: updated });
}

function handleDeleteOutgoing(req, res, ctx, id) {
  const existing = ctx.db.prepare('SELECT * FROM surat_keluar WHERE id = ?').get(id);
  if (!existing || (ctx.user.role !== 'super_admin' && existing.unit_code !== (ctx.user.unit_code || 'DPC-UP3PKU'))) {
    return sendError(res, 404, 'Surat keluar tidak ditemukan.');
  }
  if (APPROVED_STATUSES.has(existing.status)) {
    if (ctx.user.role !== 'super_admin') {
      return sendError(res, 403, 'Surat yang sudah disetujui/terbit hanya dapat dihapus atau dikembalikan oleh Super Admin.');
    }
  } else if (ctx.user.role !== 'admin' && ctx.user.role !== 'pimpinan' && ctx.user.role !== 'super_admin') {
    return sendError(res, 403, 'Hanya Ketua, Admin, atau Super Admin yang dapat menghapus surat keluar.');
  }

  ctx.db.prepare('DELETE FROM surat_keluar WHERE id = ?').run(id);
  logAudit(ctx.db, ctx.user, 'DELETE', 'surat_keluar', id, `Hapus surat keluar ${existing.letter_no}`);
  sendJson(res, 200, { ok: true });
}

module.exports = {
  handleListOutgoing,
  handleNextNumber,
  handleExportOutgoing,
  handleGetOutgoing,
  handleCreateOutgoing,
  handleUpdateOutgoing,
  handleOutgoingStatus,
  handleOutgoingSignatureOptions,
  handleDeleteOutgoing,
};
