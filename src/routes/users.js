'use strict';

const { hashPassword, revokeAllUserSessions } = require('../auth');
const { sendJson, sendError, readJsonBody, logAudit } = require('../utils/http');
const { listOrgUnitsWithKetua } = require('../utils/orgUnits');

const VALID_ROLES = new Set(['super_admin', 'admin', 'pimpinan', 'pengurus']);
const isAdminRole = (role) => role === 'admin' || role === 'super_admin';

function handleDirectoryUsers(req, res, ctx) {
  const items = ctx.db.prepare(`
    SELECT id, username, full_name, nip, jabatan, bidang, role, unit_code
    FROM users
    WHERE is_active = 1
    ORDER BY unit_code ASC, role DESC, full_name ASC
  `).all();
  const units = listOrgUnitsWithKetua(ctx.db);
  sendJson(res, 200, { items, units });
}

function handleListUsers(req, res, ctx) {
  if (!isAdminRole(ctx.user.role)) {
    return sendError(res, 403, 'Akses ditolak. Khusus Admin / Super Admin.');
  }
  const items = ctx.db.prepare(`
    SELECT id, username, full_name, nip, jabatan, bidang, role, unit_code, is_active, created_at, updated_at
    FROM users
    ORDER BY unit_code ASC, id ASC
  `).all();
  const units = listOrgUnitsWithKetua(ctx.db);
  sendJson(res, 200, { items, units });
}

async function handleCreateUser(req, res, ctx) {
  if (!isAdminRole(ctx.user.role)) {
    return sendError(res, 403, 'Akses ditolak. Khusus Admin / Super Admin.');
  }

  const body = await readJsonBody(req);
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  const fullName = String(body.full_name || '').trim();
  const nip = String(body.nip || '').trim();
  const jabatan = String(body.jabatan || '').trim();
  const bidang = String(body.bidang || 'Kesekretariatan').trim();
  const role = VALID_ROLES.has(body.role) ? body.role : 'pengurus';
  if (role === 'super_admin' && ctx.user.role !== 'super_admin') {
    return sendError(res, 403, 'Hanya Super Admin yang dapat membuat akun Super Admin.');
  }
  const unitCode = String(body.unit_code || ctx.user.unit_code || 'DPC-UP3PKU').trim().toUpperCase();
  if (!ctx.db.prepare('SELECT 1 FROM org_units WHERE unit_code = ?').get(unitCode)) {
    return sendError(res, 400, 'Unit organisasi tidak dikenal.');
  }

  if (!username || !/^[a-z0-9._-]{3,32}$/.test(username)) {
    return sendError(res, 400, 'Username harus 3-32 karakter (huruf kecil, angka, titik, underscore, atau strip).');
  }
  if (password.length < 6) {
    return sendError(res, 400, 'Password minimal 6 karakter.');
  }
  if (!fullName || !jabatan) {
    return sendError(res, 400, 'Nama lengkap dan jabatan wajib diisi.');
  }

  if (ctx.db.prepare('SELECT 1 FROM users WHERE lower(username) = ?').get(username)) {
    return sendError(res, 409, `Username "${username}" sudah terdaftar.`);
  }

  const now = new Date().toISOString();
  const result = ctx.db.prepare(`
    INSERT INTO users (username, password_hash, full_name, nip, jabatan, bidang, role, unit_code, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(username, hashPassword(password), fullName, nip, jabatan, bidang, role, unitCode, now, now);

  const id = Number(result.lastInsertRowid);
  logAudit(ctx.db, ctx.user, 'CREATE', 'user', id, `Tambah pengguna ${username} (${role} - ${unitCode})`);

  const created = ctx.db.prepare(`
    SELECT id, username, full_name, nip, jabatan, bidang, role, unit_code, is_active, created_at
    FROM users WHERE id = ?
  `).get(id);
  sendJson(res, 201, { item: created });
}

async function handleUpdateUser(req, res, ctx, id) {
  if (!isAdminRole(ctx.user.role)) {
    return sendError(res, 403, 'Akses ditolak. Khusus Admin / Super Admin.');
  }

  const existing = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!existing) {
    return sendError(res, 404, 'Pengguna tidak ditemukan.');
  }
  if (existing.role === 'super_admin' && ctx.user.role !== 'super_admin') {
    return sendError(res, 403, 'Hanya Super Admin yang dapat mengubah akun Super Admin.');
  }

  const body = await readJsonBody(req);
  const fullName = String(body.full_name ?? existing.full_name).trim();
  const nip = String(body.nip ?? existing.nip).trim();
  const jabatan = String(body.jabatan ?? existing.jabatan).trim();
  const bidang = String(body.bidang ?? existing.bidang).trim();
  const role = body.role !== undefined
    ? (VALID_ROLES.has(body.role) ? body.role : existing.role)
    : existing.role;
  if (role === 'super_admin' && ctx.user.role !== 'super_admin') {
    return sendError(res, 403, 'Hanya Super Admin yang dapat menetapkan role Super Admin.');
  }
  const unitCode = body.unit_code !== undefined
    ? String(body.unit_code || '').trim().toUpperCase()
    : (existing.unit_code || 'DPC-UP3PKU');
  if (!ctx.db.prepare('SELECT 1 FROM org_units WHERE unit_code = ?').get(unitCode)) {
    return sendError(res, 400, 'Unit organisasi tidak dikenal.');
  }
  const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : existing.is_active;

  if (!fullName || !jabatan) {
    return sendError(res, 400, 'Nama lengkap dan jabatan wajib diisi.');
  }

  // Prevent admin from deactivating themselves accidentally
  if (id === ctx.user.id && isActive === 0) {
    return sendError(res, 400, 'Anda tidak dapat menonaktifkan akun Anda sendiri.');
  }

  const now = new Date().toISOString();
  let passwordHash = existing.password_hash;
  if (body.new_password) {
    if (String(body.new_password).length < 6) {
      return sendError(res, 400, 'Password baru minimal 6 karakter.');
    }
    passwordHash = hashPassword(String(body.new_password));
    revokeAllUserSessions(ctx.db, id);
  }

  if (isActive === 0) {
    revokeAllUserSessions(ctx.db, id);
  }

  ctx.db.prepare(`
    UPDATE users
    SET full_name = ?, nip = ?, jabatan = ?, bidang = ?, role = ?, unit_code = ?, is_active = ?, password_hash = ?, updated_at = ?
    WHERE id = ?
  `).run(fullName, nip, jabatan, bidang, role, unitCode, isActive, passwordHash, now, id);

  logAudit(ctx.db, ctx.user, 'UPDATE', 'user', id, `Perbarui akun ${existing.username}`);

  const updated = ctx.db.prepare(`
    SELECT id, username, full_name, nip, jabatan, bidang, role, unit_code, is_active, created_at, updated_at
    FROM users WHERE id = ?
  `).get(id);
  sendJson(res, 200, { item: updated });
}

module.exports = {
  handleDirectoryUsers,
  handleListUsers,
  handleCreateUser,
  handleUpdateUser,
};
