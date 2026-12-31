'use strict';

const { sendJson, sendError, readJsonBody, logAudit } = require('../utils/http');
const { canReceiveIncomingDirectly } = require('../utils/orgUnits');

const VALID_DISP_STATUS = new Set(['Belum Diproses', 'Sedang Diproses', 'Selesai']);

function handleListDispositions(req, res, ctx, query) {
  const isSuper = ctx.user.role === 'super_admin';
  const unitCode = ctx.user.unit_code || 'DPC-UP3PKU';
  const conditions = isSuper ? [] : ['sm.unit_code = ?'];
  const params = isSuper ? [] : [unitCode];

  if (!canReceiveIncomingDirectly(ctx.user) || query.mine === '1') {
    conditions.push('d.to_user_id = ?');
    params.push(ctx.user.id);
  }
  if (query.status) {
    conditions.push('d.status = ?');
    params.push(query.status);
  }
  if (query.incomingId) {
    conditions.push('d.incoming_id = ?');
    params.push(Number(query.incomingId));
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const items = ctx.db.prepare(`
    SELECT d.*,
           sm.agenda_no, sm.letter_no, sm.sender, sm.subject, sm.priority, sm.received_date,
           fu.full_name AS from_user_name, fu.jabatan AS from_user_jabatan,
           tu.full_name AS to_user_name, tu.jabatan AS to_user_jabatan
    FROM disposisi d
    JOIN surat_masuk sm ON sm.id = d.incoming_id
    LEFT JOIN users fu ON fu.id = d.from_user_id
    LEFT JOIN users tu ON tu.id = d.to_user_id
    ${whereSql}
    ORDER BY d.id DESC
  `).all(...params);

  sendJson(res, 200, { items });
}

async function handleCreateDisposition(req, res, ctx) {
  if (ctx.user.role !== 'admin' && ctx.user.role !== 'pimpinan' && ctx.user.role !== 'super_admin') {
    return sendError(res, 403, 'Hanya Pimpinan, Admin, atau Super Admin yang dapat membuat disposisi.');
  }

  const body = await readJsonBody(req);
  const incomingId = Number(body.incoming_id);
  const toUserId = body.to_user_id ? Number(body.to_user_id) : null;
  const targetBidang = String(body.target_bidang || '').trim();
  const instruction = String(body.instruction || '').trim();
  const dueDate = String(body.due_date || '').trim();

  if (!incomingId || !targetBidang || !instruction) {
    return sendError(res, 400, 'Surat masuk, bidang tujuan, dan instruksi disposisi wajib diisi.');
  }

  const incoming = ctx.db.prepare('SELECT id, agenda_no, status, unit_code FROM surat_masuk WHERE id = ?').get(incomingId);
  if (!incoming || (ctx.user.role !== 'super_admin' && incoming.unit_code !== (ctx.user.unit_code || 'DPC-UP3PKU'))) {
    return sendError(res, 404, 'Surat masuk terkait tidak ditemukan.');
  }

  if (toUserId) {
    const targetUser = ctx.db.prepare('SELECT id, unit_code FROM users WHERE id = ? AND is_active = 1').get(toUserId);
    if (!targetUser) {
      return sendError(res, 400, 'Pengurus tujuan tidak valid atau tidak aktif.');
    }
    if (ctx.user.role !== 'super_admin' && targetUser.unit_code !== incoming.unit_code) {
      return sendError(res, 400, 'Penerima disposisi harus berasal dari unit organisasi yang sama.');
    }
  }

  const now = new Date().toISOString();
  const result = ctx.db.prepare(`
    INSERT INTO disposisi (
      incoming_id, from_user_id, to_user_id, target_bidang, instruction, due_date, status, notes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'Belum Diproses', '', ?, ?)
  `).run(incomingId, ctx.user.id, toUserId, targetBidang, instruction, dueDate, now, now);

  if (incoming.status === 'Diterima') {
    ctx.db.prepare("UPDATE surat_masuk SET status = 'Didisposisikan', updated_at = ? WHERE id = ?")
      .run(now, incomingId);
  }

  const dispId = Number(result.lastInsertRowid);
  logAudit(ctx.db, ctx.user, 'CREATE', 'disposisi', dispId, `Disposisi ${incoming.agenda_no} ke ${targetBidang}`);

  const item = ctx.db.prepare('SELECT * FROM disposisi WHERE id = ?').get(dispId);
  sendJson(res, 201, { item });
}

async function handleUpdateDisposition(req, res, ctx, id) {
  const existing = ctx.db.prepare(`
    SELECT d.*, sm.unit_code
    FROM disposisi d
    JOIN surat_masuk sm ON sm.id = d.incoming_id
    WHERE d.id = ?
  `).get(id);
  if (!existing || (ctx.user.role !== 'super_admin' && existing.unit_code !== (ctx.user.unit_code || 'DPC-UP3PKU'))) {
    return sendError(res, 404, 'Disposisi tidak ditemukan.');
  }

  // Only admin, pimpinan, or the assigned user can update disposition progress
  if (ctx.user.role === 'pengurus' && existing.to_user_id !== ctx.user.id) {
    return sendError(res, 403, 'Anda hanya dapat memperbarui disposisi yang ditujukan kepada Anda.');
  }

  const body = await readJsonBody(req);
  const status = body.status !== undefined
    ? (VALID_DISP_STATUS.has(body.status) ? body.status : existing.status)
    : existing.status;
  const notes = body.notes !== undefined ? String(body.notes).trim() : existing.notes;
  const now = new Date().toISOString();

  ctx.db.prepare('UPDATE disposisi SET status = ?, notes = ?, updated_at = ? WHERE id = ?')
    .run(status, notes, now, id);

  // Sync incoming letter status based on all its dispositions
  const allDisps = ctx.db.prepare('SELECT status FROM disposisi WHERE incoming_id = ?').all(existing.incoming_id);
  if (allDisps.length > 0) {
    const allDone = allDisps.every((d) => d.status === 'Selesai');
    const anyInProgress = allDisps.some((d) => d.status === 'Sedang Diproses' || d.status === 'Selesai');
    const nextIncomingStatus = allDone ? 'Selesai' : (anyInProgress ? 'Diproses' : 'Didisposisikan');
    ctx.db.prepare("UPDATE surat_masuk SET status = ?, updated_at = ? WHERE id = ? AND status != 'Diarsipkan'")
      .run(nextIncomingStatus, now, existing.incoming_id);
  }

  logAudit(ctx.db, ctx.user, 'UPDATE', 'disposisi', id, `Status disposisi #${id} -> ${status}`);
  const updated = ctx.db.prepare('SELECT * FROM disposisi WHERE id = ?').get(id);
  sendJson(res, 200, { item: updated });
}

module.exports = {
  handleListDispositions,
  handleCreateDisposition,
  handleUpdateDisposition,
};
