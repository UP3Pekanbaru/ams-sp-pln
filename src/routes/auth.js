'use strict';

const {
  verifyPassword,
  hashPassword,
  createSession,
  revokeSession,
  revokeAllUserSessions,
  buildSessionCookie,
} = require('../auth');
const { sendJson, sendError, readJsonBody, logAudit } = require('../utils/http');
const { getOrgForUnit, listOrgUnitsWithKetua } = require('../utils/orgUnits');

async function handleLogin(req, res, ctx) {
  const body = await readJsonBody(req);
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');

  if (!username || !password) {
    return sendError(res, 400, 'Username dan password wajib diisi.');
  }

  const user = ctx.db.prepare(`
    SELECT id, username, password_hash, full_name, nip, jabatan, bidang, role, unit_code, is_active
    FROM users
    WHERE lower(username) = ?
  `).get(username);

  if (!user || !verifyPassword(password, user.password_hash)) {
    return sendError(res, 401, 'Username atau password salah.');
  }

  if (!user.is_active) {
    return sendError(res, 403, 'Akun Anda dinonaktifkan. Hubungi Admin/Sekretaris.');
  }

  const session = createSession(ctx.db, user.id, ctx.config.sessionTtlMs);
  const cookie = buildSessionCookie(
    ctx.config.sessionCookieName,
    session.token,
    Math.floor(ctx.config.sessionTtlMs / 1000)
  );

  logAudit(ctx.db, user, 'LOGIN', 'session', user.id, `Login berhasil oleh ${user.username}`);

  sendJson(
    res,
    200,
    {
      user: {
        id: user.id,
        username: user.username,
        full_name: user.full_name,
        nip: user.nip,
        jabatan: user.jabatan,
        bidang: user.bidang,
        role: user.role,
        unit_code: user.unit_code || 'DPC-UP3PKU',
      },
      expiresAt: session.expiresAt,
    },
    { 'Set-Cookie': cookie }
  );
}

async function handleLogout(req, res, ctx) {
  if (ctx.sessionToken) {
    revokeSession(ctx.db, ctx.sessionToken);
  }
  if (ctx.user) {
    logAudit(ctx.db, ctx.user, 'LOGOUT', 'session', ctx.user.id, `Logout oleh ${ctx.user.username}`);
  }
  const clearCookie = buildSessionCookie(ctx.config.sessionCookieName, '', 0);
  sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie });
}

function handleMe(req, res, ctx) {
  if (!ctx.user) {
    return sendError(res, 401, 'Sesi tidak valid atau telah berakhir.');
  }
  const unitCode = ctx.user.unit_code || 'DPC-UP3PKU';
  const org = getOrgForUnit(ctx.db, unitCode);
  const units = listOrgUnitsWithKetua(ctx.db);
  sendJson(res, 200, {
    user: {
      id: ctx.user.id,
      username: ctx.user.username,
      full_name: ctx.user.full_name,
      nip: ctx.user.nip,
      jabatan: ctx.user.jabatan,
      bidang: ctx.user.bidang,
      role: ctx.user.role,
      unit_code: unitCode,
    },
    org,
    units,
  });
}

async function handleChangePassword(req, res, ctx) {
  const body = await readJsonBody(req);
  const currentPassword = String(body.currentPassword || '');
  const newPassword = String(body.newPassword || '');

  if (!currentPassword || !newPassword) {
    return sendError(res, 400, 'Password lama dan password baru wajib diisi.');
  }
  if (newPassword.length < 6) {
    return sendError(res, 400, 'Password baru minimal 6 karakter.');
  }

  const row = ctx.db.prepare('SELECT id, username, password_hash FROM users WHERE id = ?').get(ctx.user.id);
  if (!row || !verifyPassword(currentPassword, row.password_hash)) {
    return sendError(res, 400, 'Password saat ini tidak sesuai.');
  }

  const nextHash = hashPassword(newPassword);
  ctx.db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
    .run(nextHash, new Date().toISOString(), ctx.user.id);

  // Revoke other sessions and issue a fresh cookie so current session stays valid
  revokeAllUserSessions(ctx.db, ctx.user.id);
  const session = createSession(ctx.db, ctx.user.id, ctx.config.sessionTtlMs);
  const cookie = buildSessionCookie(
    ctx.config.sessionCookieName,
    session.token,
    Math.floor(ctx.config.sessionTtlMs / 1000)
  );

  logAudit(ctx.db, ctx.user, 'CHANGE_PASSWORD', 'user', ctx.user.id, 'Pengguna mengubah password sendiri');
  sendJson(res, 200, { ok: true, message: 'Password berhasil diperbarui.' }, { 'Set-Cookie': cookie });
}

module.exports = {
  handleLogin,
  handleLogout,
  handleMe,
  handleChangePassword,
};
