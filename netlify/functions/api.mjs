import crypto from 'node:crypto';
import { getDatabase } from '@netlify/database';
import authMod from '../../src/auth.js';
import httpMod from '../../src/utils/http.js';
import letterNoMod from '../../src/utils/letterNumber.js';
import sanitizeMod from '../../src/utils/sanitizeHtml.js';
import orgUnitsMod from '../../src/utils/orgUnits.js';
import {
  qAll,
  qOne,
  qExec,
  ensureSeeded,
  getOrgForUnitPg,
  listOrgUnitsWithKetuaPg,
  getNextIncomingAgendaNoPg,
  getNextOutgoingDetailsPg,
  getNextNotulenNoPg,
  getNextArchiveNoPg,
  syncOutgoingToInternalRecipientsPg,
  logAuditPg,
  hashToken,
  createSessionPg,
  getSessionUserPg,
} from '../../src/netlify/db.mjs';
import { saveUploadedFileBlob, readUploadedFileBlob } from '../../src/netlify/files.mjs';

const { hashPassword, verifyPassword, parseCookies, buildSessionCookie } = authMod;
const { buildCsv } = httpMod;
const { extractYear } = letterNoMod;
const { sanitizeRichHtml } = sanitizeMod;
const { APPROVED_STATUSES, canReceiveIncomingDirectly, parseRecipientUnits } = orgUnitsMod;

const SESSION_COOKIE = 'ams_sp_pln_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const VALID_PRIORITIES = new Set(['Biasa', 'Penting', 'Segera', 'Rahasia']);
const VALID_IN_STATUSES = new Set(['Diterima', 'Didisposisikan', 'Diproses', 'Selesai', 'Diarsipkan']);
const VALID_DISP_STATUSES = new Set(['Belum Diproses', 'Sedang Diproses', 'Selesai']);
const VALID_OUT_STATUSES = new Set(['Draft', 'Menunggu Persetujuan', 'Disetujui', 'Terkirim', 'Diarsipkan']);
const VALID_NOT_STATUSES = new Set(['Draft', 'Menunggu Persetujuan', 'Disetujui', 'Diarsipkan']);
const NOT_APPROVED_STATUSES = new Set(['Disetujui', 'Diarsipkan']);
const VALID_SIGN_MODES = new Set(['manual', 'digital']);
const VALID_SIGNER_MODES = new Set(['single', 'dual']);
const VALID_ROLES = new Set(['super_admin', 'admin', 'pimpinan', 'pengurus']);
const VALID_ARCHIVE_SCOPES = new Set(['semua_unit', 'unit_sendiri']);

function jsonRes(status, data, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function errRes(status, message) {
  return jsonRes(status, { error: message });
}

function csvRes(filename, headers, rows) {
  const csv = buildCsv(headers, rows);
  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}

async function readJsonSafe(req) {
  try {
    const text = await req.text();
    if (!text) return {};
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('Format JSON tidak valid.'), { statusCode: 400 });
  }
}

async function parsePayload(req) {
  const ct = (req.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('multipart/form-data')) {
    const form = await req.formData();
    const fields = {};
    const files = {};
    const fileArrays = {};
    for (const [k, v] of form.entries()) {
      if (typeof v === 'object' && v !== null && typeof v.arrayBuffer === 'function') {
        if (v.size > 0) {
          if (!files[k]) files[k] = v;
          if (!fileArrays[k]) fileArrays[k] = [];
          fileArrays[k].push(v);
        }
      } else {
        fields[k] = String(v);
      }
    }
    return { fields, files, fileArrays };
  }
  const fields = await readJsonSafe(req);
  return { fields, files: {}, fileArrays: {} };
}

function makeSignToken(year, prefix = 'SPPLN') {
  return `${prefix}-${year}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

async function buildInternalRecipientTextPg(db, unitCodes) {
  if (!Array.isArray(unitCodes) || unitCodes.length === 0) return '';
  const labels = [];
  for (const code of unitCodes) {
    const u = await qOne(db, 'SELECT org_level, unit_name FROM org_units WHERE unit_code = $1', [code]);
    if (!u) {
      labels.push(code);
    } else {
      const prefix = u.org_level === 'DEWAN PIMPINAN DAERAH' ? 'Ketua DPD SP PLN' : 'Ketua DPC SP PLN';
      labels.push(`${prefix} ${u.unit_name}`);
    }
  }
  return labels.length === 1 ? labels[0] : labels.map((lbl, idx) => `${idx + 1}. ${lbl}`).join('\n');
}

function buildWhere(conditions) {
  return conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
}

export default async (req) => {
  try {
    const url = new URL(req.url);
    const pathname = url.pathname;
    const method = req.method.toUpperCase();
    const query = Object.fromEntries(url.searchParams.entries());

    if (pathname === '/api/health' && method === 'GET') {
      return jsonRes(200, { status: 'ok', app: 'AMS SP PLN', platform: 'netlify' });
    }

    const db = getDatabase();
    await ensureSeeded(db);

    if (pathname === '/api/verify' && method === 'GET') {
      const token = String(query.token || '').trim();
      if (!token) return errRes(400, 'Token verifikasi wajib disertakan.');
      const verifyUrl = `${url.origin}/verify?token=${encodeURIComponent(token)}`;

      const sk = await qOne(
        db,
        `SELECT sk.letter_no, sk.letter_date, sk.unit_code, sk.subject, sk.recipient, sk.signer_right_title, sk.signer_right_name,
                sk.status, sk.approved_at, sk.digital_sign_token,
                au.full_name AS approved_by_name, au.jabatan AS approved_by_jabatan
         FROM surat_keluar sk
         LEFT JOIN users au ON au.id = sk.approved_by
         WHERE sk.digital_sign_token = $1 AND sk.status IN ('Disetujui', 'Terkirim', 'Diarsipkan')`,
        [token]
      );
      if (sk) {
        const org = await getOrgForUnitPg(db, sk.unit_code);
        const jabatanPengirim = sk.approved_by_jabatan || `${sk.signer_right_title || 'KETUA'} ${org.short_label || sk.unit_code}`;
        const unitPengirim = `${org.org_level || ''} ${org.org_name || 'SERIKAT PEKERJA PT PLN (PERSERO)'}${org.unit_name ? ` — ${org.unit_name}` : ''}`.trim();
        return jsonRes(200, {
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
        });
      }

      const notu = await qOne(
        db,
        `SELECT n.notulen_no, n.unit_code, n.meeting_title, n.meeting_date, n.agenda, n.status, n.approved_at,
                n.digital_sign_token, au.full_name AS approved_by_name, au.jabatan AS approved_by_jabatan
         FROM notulen_rapat n
         LEFT JOIN users au ON au.id = n.approved_by
         WHERE n.digital_sign_token = $1 AND n.status IN ('Disetujui', 'Diarsipkan')`,
        [token]
      );
      if (notu) {
        const org = await getOrgForUnitPg(db, notu.unit_code);
        const jabatanPengirim = notu.approved_by_jabatan || `KETUA ${org.short_label || notu.unit_code}`;
        const unitPengirim = `${org.org_level || ''} ${org.org_name || 'SERIKAT PEKERJA PT PLN (PERSERO)'}${org.unit_name ? ` — ${org.unit_name}` : ''}`.trim();
        return jsonRes(200, {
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
        });
      }
      return errRes(404, 'Dokumen dengan kode verifikasi ini tidak ditemukan atau belum disetujui.');
    }

    const cookies = parseCookies(req.headers.get('cookie') || '');
    const sessionToken = cookies[SESSION_COOKIE] || null;
    const user = await getSessionUserPg(db, sessionToken);

    if (pathname === '/api/auth/login' && method === 'POST') {
      const body = await readJsonSafe(req);
      const username = String(body.username || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!username || !password) return errRes(400, 'Username dan password wajib diisi.');

      const found = await qOne(
        db,
        'SELECT id, username, password_hash, full_name, nip, jabatan, bidang, role, unit_code, is_active FROM users WHERE lower(username) = $1',
        [username]
      );
      if (!found || !verifyPassword(password, found.password_hash)) {
        return errRes(401, 'Username atau password salah.');
      }
      if (!found.is_active) {
        return errRes(403, 'Akun Anda dinonaktifkan. Hubungi Admin/Sekretaris.');
      }
      const session = await createSessionPg(db, found.id, SESSION_TTL_MS);
      const cookie = buildSessionCookie(SESSION_COOKIE, session.token, Math.floor(SESSION_TTL_MS / 1000));
      await logAuditPg(db, found, 'LOGIN', 'session', found.id, `Login berhasil oleh ${found.username}`);
      return jsonRes(
        200,
        {
          user: {
            id: found.id,
            username: found.username,
            full_name: found.full_name,
            nip: found.nip,
            jabatan: found.jabatan,
            bidang: found.bidang,
            role: found.role,
            unit_code: found.unit_code || 'DPC-UP3PKU',
          },
          expiresAt: session.expiresAt,
        },
        { 'Set-Cookie': cookie }
      );
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      if (sessionToken) {
        await qExec(db, 'DELETE FROM sessions WHERE token_hash = $1', [hashToken(sessionToken)]);
      }
      if (user) {
        await logAuditPg(db, user, 'LOGOUT', 'session', user.id, `Logout oleh ${user.username}`);
      }
      return jsonRes(200, { ok: true }, { 'Set-Cookie': buildSessionCookie(SESSION_COOKIE, '', 0) });
    }

    if (!user) {
      return errRes(401, 'Autentikasi diperlukan. Silakan login terlebih dahulu.');
    }

    if (pathname === '/api/auth/me' && method === 'GET') {
      const unitCode = user.unit_code || 'DPC-UP3PKU';
      const org = await getOrgForUnitPg(db, unitCode);
      const units = await listOrgUnitsWithKetuaPg(db);
      return jsonRes(200, {
        user: {
          id: user.id,
          username: user.username,
          full_name: user.full_name,
          nip: user.nip,
          jabatan: user.jabatan,
          bidang: user.bidang,
          role: user.role,
          unit_code: unitCode,
        },
        org,
        units,
      });
    }

    if (pathname === '/api/auth/change-password' && method === 'POST') {
      const body = await readJsonSafe(req);
      const currentPassword = String(body.currentPassword || '');
      const newPassword = String(body.newPassword || '');
      if (!currentPassword || !newPassword) return errRes(400, 'Password lama dan password baru wajib diisi.');
      if (newPassword.length < 6) return errRes(400, 'Password baru minimal 6 karakter.');
      const row = await qOne(db, 'SELECT id, username, password_hash FROM users WHERE id = $1', [user.id]);
      if (!row || !verifyPassword(currentPassword, row.password_hash)) {
        return errRes(400, 'Password saat ini tidak sesuai.');
      }
      await qExec(db, 'UPDATE users SET password_hash = $1, updated_at = $2 WHERE id = $3', [
        hashPassword(newPassword),
        new Date().toISOString(),
        user.id,
      ]);
      await qExec(db, 'DELETE FROM sessions WHERE user_id = $1', [user.id]);
      const session = await createSessionPg(db, user.id, SESSION_TTL_MS);
      await logAuditPg(db, user, 'CHANGE_PASSWORD', 'user', user.id, 'Pengguna mengubah password sendiri');
      return jsonRes(
        200,
        { ok: true, message: 'Password berhasil diperbarui.' },
        { 'Set-Cookie': buildSessionCookie(SESSION_COOKIE, session.token, Math.floor(SESSION_TTL_MS / 1000)) }
      );
    }

    // ==================== DASHBOARD ====================
    if (pathname === '/api/dashboard' && method === 'GET') {
      const now = new Date();
      const monthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}%`;
      const isSuper = user.role === 'super_admin';
      const directIncoming = canReceiveIncomingDirectly(user);
      const unitCode = user.unit_code || 'DPC-UP3PKU';

      let smConds = [];
      let smParams = [];
      let skConds = [];
      let skParams = [];
      let dispConds = ["d.status != 'Selesai'"];
      let dispParams = [];

      if (!isSuper) {
        smConds.push(`sm.unit_code = $${smParams.length + 1}`);
        smParams.push(unitCode);
        skConds.push(`sk.unit_code = $${skParams.length + 1}`);
        skParams.push(unitCode);
        dispConds.push(`sm.unit_code = $${dispParams.length + 1}`);
        dispParams.push(unitCode);
      }
      if (!directIncoming) {
        smConds.push(`EXISTS (SELECT 1 FROM disposisi d WHERE d.incoming_id = sm.id AND d.to_user_id = $${smParams.length + 1})`);
        smParams.push(user.id);
        dispConds.push(`d.to_user_id = $${dispParams.length + 1}`);
        dispParams.push(user.id);
      }

      const smWhere = buildWhere(smConds);
      const skWhere = buildWhere(skConds);
      const dispWhere = buildWhere(dispConds);

      const totalIncoming = (await qOne(db, `SELECT COUNT(*)::int AS cnt FROM surat_masuk sm ${smWhere}`, smParams)).cnt;
      const totalOutgoing = (await qOne(db, `SELECT COUNT(*)::int AS cnt FROM surat_keluar sk ${skWhere}`, skParams)).cnt;
      const incomingMonth = (
        await qOne(
          db,
          `SELECT COUNT(*)::int AS cnt FROM surat_masuk sm ${buildWhere([...smConds, `sm.received_date LIKE $${smParams.length + 1}`])}`,
          [...smParams, monthPrefix]
        )
      ).cnt;
      const outgoingMonth = (
        await qOne(
          db,
          `SELECT COUNT(*)::int AS cnt FROM surat_keluar sk ${buildWhere([...skConds, `sk.letter_date LIKE $${skParams.length + 1}`])}`,
          [...skParams, monthPrefix]
        )
      ).cnt;
      const pendingDispositions = (
        await qOne(db, `SELECT COUNT(*)::int AS cnt FROM disposisi d JOIN surat_masuk sm ON sm.id = d.incoming_id ${dispWhere}`, dispParams)
      ).cnt;
      const myPendingDispositions = (
        await qOne(db, "SELECT COUNT(*)::int AS cnt FROM disposisi WHERE to_user_id = $1 AND status != 'Selesai'", [user.id])
      ).cnt;
      const waitingApproval = (
        await qOne(
          db,
          `SELECT COUNT(*)::int AS cnt FROM surat_keluar sk ${buildWhere([...skConds, "sk.status = 'Menunggu Persetujuan'"])}`,
          skParams
        )
      ).cnt;
      const unreadIncomingDigital = (
        await qOne(
          db,
          `SELECT COUNT(*)::int AS cnt FROM surat_masuk sm ${buildWhere([...smConds, 'sm.source_outgoing_id IS NOT NULL', 'sm.is_read = 0'])}`,
          smParams
        )
      ).cnt;

      const recentIncoming = await qAll(
        db,
        `SELECT sm.id, sm.agenda_no, sm.letter_no, sm.received_date, sm.sender, sm.subject, sm.priority, sm.status,
                sm.unit_code, sm.source_outgoing_id, sm.source_unit_code, sm.is_read
         FROM surat_masuk sm ${smWhere}
         ORDER BY sm.received_date DESC, sm.id DESC LIMIT 5`,
        smParams
      );
      const recentOutgoing = await qAll(
        db,
        `SELECT sk.id, sk.agenda_no, sk.letter_no, sk.letter_date, sk.unit_code, sk.recipient, sk.subject, sk.priority, sk.status
         FROM surat_keluar sk ${skWhere}
         ORDER BY sk.letter_date DESC, sk.id DESC LIMIT 5`,
        skParams
      );
      const pendingDispList = await qAll(
        db,
        `SELECT d.id, d.incoming_id, d.target_bidang, d.instruction, d.due_date, d.status,
                sm.agenda_no, sm.subject, sm.sender, u.full_name AS to_user_name
         FROM disposisi d
         JOIN surat_masuk sm ON sm.id = d.incoming_id
         LEFT JOIN users u ON u.id = d.to_user_id
         ${dispWhere}
         ORDER BY d.id DESC LIMIT 6`,
        dispParams
      );

      return jsonRes(200, {
        stats: {
          totalIncoming,
          totalOutgoing,
          incomingMonth,
          outgoingMonth,
          pendingDispositions,
          myPendingDispositions,
          waitingApproval,
          unreadIncomingDigital,
        },
        recentIncoming,
        recentOutgoing,
        pendingDispositions: pendingDispList,
        categoryStats: [],
      });
    }

    // ==================== SURAT MASUK ====================
    const buildIncomingFilter = () => {
      const conds = [];
      const params = [];
      const add = (expr, val) => {
        params.push(val);
        conds.push(expr.replace('?', `$${params.length}`));
      };
      if (user.role !== 'super_admin') {
        add('sm.unit_code = ?', user.unit_code || 'DPC-UP3PKU');
      } else if (query.unit_code) {
        add('sm.unit_code = ?', String(query.unit_code).trim().toUpperCase());
      }
      if (!canReceiveIncomingDirectly(user)) {
        add('EXISTS (SELECT 1 FROM disposisi d WHERE d.incoming_id = sm.id AND d.to_user_id = ?)', user.id);
      }
      if (query.q) {
        const like = `%${query.q.trim()}%`;
        params.push(like);
        const p = `$${params.length}`;
        conds.push(`(sm.agenda_no ILIKE ${p} OR sm.letter_no ILIKE ${p} OR sm.sender ILIKE ${p} OR sm.subject ILIKE ${p})`);
      }
      if (query.priority) add('sm.priority = ?', query.priority);
      if (query.status) add('sm.status = ?', query.status);
      if (query.category) add('sm.category = ?', query.category);
      if (query.fromDate) add('sm.received_date >= ?', query.fromDate);
      if (query.toDate) add('sm.received_date <= ?', query.toDate);
      return { whereSql: buildWhere(conds), params };
    };

    if (pathname === '/api/incoming' && method === 'GET') {
      const { whereSql, params } = buildIncomingFilter();
      const items = await qAll(
        db,
        `SELECT sm.*, f.original_name AS file_name, f.size_bytes AS file_size, u.full_name AS created_by_name,
                (SELECT COUNT(*)::int FROM disposisi d WHERE d.incoming_id = sm.id) AS disposition_count
         FROM surat_masuk sm
         LEFT JOIN files f ON f.id = sm.file_id
         LEFT JOIN users u ON u.id = sm.created_by
         ${whereSql}
         ORDER BY sm.received_date DESC, sm.id DESC`,
        params
      );
      return jsonRes(200, { items });
    }

    if (pathname === '/api/incoming/export' && method === 'GET') {
      const { whereSql, params } = buildIncomingFilter();
      const rows = await qAll(
        db,
        `SELECT sm.agenda_no, sm.letter_no, sm.letter_date, sm.received_date, sm.sender, sm.subject, sm.category, sm.priority, sm.status, sm.summary
         FROM surat_masuk sm ${whereSql} ORDER BY sm.received_date DESC, sm.id DESC`,
        params
      );
      return csvRes(
        'agenda-surat-masuk-sp-pln.csv',
        ['No. Agenda', 'Nomor Surat Asal', 'Tanggal Surat', 'Tanggal Diterima', 'Pengirim', 'Perihal', 'Kategori', 'Sifat', 'Status', 'Ringkasan'],
        rows.map((r) => [r.agenda_no, r.letter_no, r.letter_date, r.received_date, r.sender, r.subject, r.category, r.priority, r.status, r.summary])
      );
    }

    if (pathname === '/api/incoming' && method === 'POST') {
      if (!canReceiveIncomingDirectly(user)) {
        return errRes(403, 'Hanya Ketua atau Sekretariatan yang dapat mencatat surat masuk.');
      }
      const { fields, files } = await parsePayload(req);
      const letterNo = String(fields.letter_no || '').trim();
      const letterDate = String(fields.letter_date || '').trim();
      const receivedDate = String(fields.received_date || new Date().toISOString().slice(0, 10)).trim();
      const sender = String(fields.sender || '').trim();
      const subject = String(fields.subject || '').trim();
      const category = String(fields.category || 'Umum').trim() || 'Umum';
      const priority = VALID_PRIORITIES.has(fields.priority) ? fields.priority : 'Biasa';
      const summary = String(fields.summary || '').trim();
      if (!letterNo || !letterDate || !sender || !subject) {
        return errRes(400, 'Nomor surat asal, tanggal surat, pengirim, dan perihal wajib diisi.');
      }
      const fileId = files.attachment ? await saveUploadedFileBlob(db, files.attachment, user.id) : null;
      const agendaNo = await getNextIncomingAgendaNoPg(db, receivedDate);
      const now = new Date().toISOString();
      const unitCode = user.unit_code || 'DPC-UP3PKU';
      const created = await qOne(
        db,
        `INSERT INTO surat_masuk (
          agenda_no, letter_no, letter_date, received_date, sender, subject,
          category, priority, status, summary, file_id, created_by, unit_code, is_read, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Diterima',$9,$10,$11,$12,1,$13,$14) RETURNING *`,
        [agendaNo, letterNo, letterDate, receivedDate, sender, subject, category, priority, summary, fileId, user.id, unitCode, now, now]
      );
      await logAuditPg(db, user, 'CREATE', 'surat_masuk', created.id, `Catat surat masuk ${agendaNo}: ${subject}`);
      return jsonRes(201, { item: created });
    }

    const incomingMatch = pathname.match(/^\/api\/incoming\/(\d+)$/);
    if (incomingMatch) {
      const id = Number(incomingMatch[1]);
      if (method === 'GET') {
        const item = await qOne(
          db,
          `SELECT sm.*, f.original_name AS file_name, f.mime_type AS file_mime, f.size_bytes AS file_size, u.full_name AS created_by_name
           FROM surat_masuk sm
           LEFT JOIN files f ON f.id = sm.file_id
           LEFT JOIN users u ON u.id = sm.created_by
           WHERE sm.id = $1`,
          [id]
        );
        if (!item || (user.role !== 'super_admin' && item.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
          return errRes(404, 'Surat masuk tidak ditemukan.');
        }
        if (!canReceiveIncomingDirectly(user)) {
          const hasDisp = await qOne(db, 'SELECT 1 FROM disposisi WHERE incoming_id = $1 AND to_user_id = $2', [id, user.id]);
          if (!hasDisp) return errRes(403, 'Surat masuk hanya dapat diakses oleh Ketua, Sekretariatan, atau penerima disposisi.');
        }
        if (item.source_outgoing_id && item.is_read === 0) {
          await qExec(db, 'UPDATE surat_masuk SET is_read = 1 WHERE id = $1', [id]);
          item.is_read = 1;
        }
        let digitalLetter = null;
        let senderOrg = null;
        if (item.source_outgoing_id) {
          digitalLetter = await qOne(
            db,
            `SELECT sk.*, f.original_name AS file_name, f.mime_type AS file_mime, f.size_bytes AS file_size,
                    cu.full_name AS created_by_name, au.full_name AS approved_by_name
             FROM surat_keluar sk
             LEFT JOIN files f ON f.id = sk.file_id
             LEFT JOIN users cu ON cu.id = sk.created_by
             LEFT JOIN users au ON au.id = sk.approved_by
             WHERE sk.id = $1`,
            [item.source_outgoing_id]
          );
          if (digitalLetter) senderOrg = await getOrgForUnitPg(db, digitalLetter.unit_code);
        }
        const dispositions = await qAll(
          db,
          `SELECT d.*, fu.full_name AS from_user_name, fu.jabatan AS from_user_jabatan,
                  tu.full_name AS to_user_name, tu.jabatan AS to_user_jabatan
           FROM disposisi d
           LEFT JOIN users fu ON fu.id = d.from_user_id
           LEFT JOIN users tu ON tu.id = d.to_user_id
           WHERE d.incoming_id = $1 ORDER BY d.id DESC`,
          [id]
        );
        return jsonRes(200, { item, dispositions, digital_letter: digitalLetter, sender_org: senderOrg });
      }
      if (method === 'PUT') {
        if (!canReceiveIncomingDirectly(user)) {
          return errRes(403, 'Hanya Ketua atau Sekretariatan yang dapat mengubah data surat masuk.');
        }
        const existing = await qOne(db, 'SELECT * FROM surat_masuk WHERE id = $1', [id]);
        if (!existing || (user.role !== 'super_admin' && existing.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
          return errRes(404, 'Surat masuk tidak ditemukan.');
        }
        const { fields, files } = await parsePayload(req);
        const letterNo = String(fields.letter_no ?? existing.letter_no).trim();
        const letterDate = String(fields.letter_date ?? existing.letter_date).trim();
        const receivedDate = String(fields.received_date ?? existing.received_date).trim();
        const sender = String(fields.sender ?? existing.sender).trim();
        const subject = String(fields.subject ?? existing.subject).trim();
        const category = String(fields.category ?? existing.category).trim() || 'Umum';
        const priority = fields.priority !== undefined && VALID_PRIORITIES.has(fields.priority) ? fields.priority : existing.priority;
        const status = fields.status !== undefined && VALID_IN_STATUSES.has(fields.status) ? fields.status : existing.status;
        const summary = String(fields.summary ?? existing.summary).trim();
        if (!letterNo || !letterDate || !sender || !subject) {
          return errRes(400, 'Nomor surat asal, tanggal surat, pengirim, dan perihal wajib diisi.');
        }
        let fileId = existing.file_id;
        if (files.attachment) fileId = await saveUploadedFileBlob(db, files.attachment, user.id);
        const updated = await qOne(
          db,
          `UPDATE surat_masuk SET letter_no=$1, letter_date=$2, received_date=$3, sender=$4, subject=$5,
           category=$6, priority=$7, status=$8, summary=$9, file_id=$10, updated_at=$11 WHERE id=$12 RETURNING *`,
          [letterNo, letterDate, receivedDate, sender, subject, category, priority, status, summary, fileId, new Date().toISOString(), id]
        );
        await logAuditPg(db, user, 'UPDATE', 'surat_masuk', id, `Perbarui surat masuk ${existing.agenda_no}`);
        return jsonRes(200, { item: updated });
      }
      if (method === 'DELETE') {
        if (user.role !== 'super_admin') return errRes(403, 'Hanya Super Admin yang dapat menghapus data surat masuk.');
        const existing = await qOne(db, 'SELECT * FROM surat_masuk WHERE id = $1', [id]);
        if (!existing) return errRes(404, 'Surat masuk tidak ditemukan.');
        await qExec(db, 'DELETE FROM surat_masuk WHERE id = $1', [id]);
        await logAuditPg(db, user, 'DELETE', 'surat_masuk', id, `Hapus surat masuk ${existing.agenda_no}`);
        return jsonRes(200, { ok: true });
      }
    }

    // ==================== DISPOSISI ====================
    if (pathname === '/api/dispositions' && method === 'GET') {
      const conds = [];
      const params = [];
      const add = (expr, val) => {
        params.push(val);
        conds.push(expr.replace('?', `$${params.length}`));
      };
      if (user.role !== 'super_admin') add('sm.unit_code = ?', user.unit_code || 'DPC-UP3PKU');
      if (!canReceiveIncomingDirectly(user) || query.mine === '1') add('d.to_user_id = ?', user.id);
      if (query.status) add('d.status = ?', query.status);
      if (query.incomingId) add('d.incoming_id = ?', Number(query.incomingId));
      const items = await qAll(
        db,
        `SELECT d.*, sm.agenda_no, sm.letter_no, sm.sender, sm.subject, sm.priority, sm.received_date,
                fu.full_name AS from_user_name, fu.jabatan AS from_user_jabatan,
                tu.full_name AS to_user_name, tu.jabatan AS to_user_jabatan
         FROM disposisi d
         JOIN surat_masuk sm ON sm.id = d.incoming_id
         LEFT JOIN users fu ON fu.id = d.from_user_id
         LEFT JOIN users tu ON tu.id = d.to_user_id
         ${buildWhere(conds)}
         ORDER BY d.id DESC`,
        params
      );
      return jsonRes(200, { items });
    }

    if (pathname === '/api/dispositions' && method === 'POST') {
      if (user.role !== 'admin' && user.role !== 'pimpinan' && user.role !== 'super_admin') {
        return errRes(403, 'Hanya Pimpinan, Admin, atau Super Admin yang dapat membuat disposisi.');
      }
      const body = await readJsonSafe(req);
      const incomingId = Number(body.incoming_id);
      const toUserId = body.to_user_id ? Number(body.to_user_id) : null;
      const targetBidang = String(body.target_bidang || '').trim();
      const instruction = String(body.instruction || '').trim();
      const dueDate = String(body.due_date || '').trim();
      if (!incomingId || !targetBidang || !instruction) {
        return errRes(400, 'Surat masuk, bidang tujuan, dan instruksi disposisi wajib diisi.');
      }
      const incoming = await qOne(db, 'SELECT id, agenda_no, status, unit_code FROM surat_masuk WHERE id = $1', [incomingId]);
      if (!incoming || (user.role !== 'super_admin' && incoming.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
        return errRes(404, 'Surat masuk terkait tidak ditemukan.');
      }
      if (toUserId) {
        const targetUser = await qOne(db, 'SELECT id, unit_code FROM users WHERE id = $1 AND is_active = 1', [toUserId]);
        if (!targetUser) return errRes(400, 'Pengurus tujuan tidak valid atau tidak aktif.');
        if (user.role !== 'super_admin' && targetUser.unit_code !== incoming.unit_code) {
          return errRes(400, 'Penerima disposisi harus berasal dari unit organisasi yang sama.');
        }
      }
      const now = new Date().toISOString();
      const item = await qOne(
        db,
        `INSERT INTO disposisi (incoming_id, from_user_id, to_user_id, target_bidang, instruction, due_date, status, notes, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,'Belum Diproses','',$7,$8) RETURNING *`,
        [incomingId, user.id, toUserId, targetBidang, instruction, dueDate, now, now]
      );
      if (incoming.status === 'Diterima') {
        await qExec(db, "UPDATE surat_masuk SET status = 'Didisposisikan', updated_at = $1 WHERE id = $2", [now, incomingId]);
      }
      await logAuditPg(db, user, 'CREATE', 'disposisi', item.id, `Disposisi ${incoming.agenda_no} ke ${targetBidang}`);
      return jsonRes(201, { item });
    }

    const dispMatch = pathname.match(/^\/api\/dispositions\/(\d+)$/);
    if (dispMatch && method === 'PUT') {
      const id = Number(dispMatch[1]);
      const existing = await qOne(
        db,
        'SELECT d.*, sm.unit_code FROM disposisi d JOIN surat_masuk sm ON sm.id = d.incoming_id WHERE d.id = $1',
        [id]
      );
      if (!existing || (user.role !== 'super_admin' && existing.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
        return errRes(404, 'Disposisi tidak ditemukan.');
      }
      if (user.role === 'pengurus' && existing.to_user_id !== user.id) {
        return errRes(403, 'Anda hanya dapat memperbarui disposisi yang ditujukan kepada Anda.');
      }
      const body = await readJsonSafe(req);
      const status = body.status !== undefined && VALID_DISP_STATUSES.has(body.status) ? body.status : existing.status;
      const notes = body.notes !== undefined ? String(body.notes).trim() : existing.notes;
      const now = new Date().toISOString();
      const updated = await qOne(
        db,
        'UPDATE disposisi SET status = $1, notes = $2, updated_at = $3 WHERE id = $4 RETURNING *',
        [status, notes, now, id]
      );
      const allDisps = await qAll(db, 'SELECT status FROM disposisi WHERE incoming_id = $1', [existing.incoming_id]);
      if (allDisps.length > 0) {
        const allDone = allDisps.every((d) => d.status === 'Selesai');
        const anyInProgress = allDisps.some((d) => d.status === 'Sedang Diproses' || d.status === 'Selesai');
        const nextStatus = allDone ? 'Selesai' : anyInProgress ? 'Diproses' : 'Didisposisikan';
        await qExec(db, "UPDATE surat_masuk SET status = $1, updated_at = $2 WHERE id = $3 AND status != 'Diarsipkan'", [
          nextStatus,
          now,
          existing.incoming_id,
        ]);
      }
      await logAuditPg(db, user, 'UPDATE', 'disposisi', id, `Status disposisi #${id} -> ${status}`);
      return jsonRes(200, { item: updated });
    }

    // ==================== SURAT KELUAR ====================
    const buildOutgoingFilter = () => {
      const conds = [];
      const params = [];
      const add = (expr, val) => {
        params.push(val);
        conds.push(expr.replace('?', `$${params.length}`));
      };
      if (user.role !== 'super_admin') {
        add('sk.unit_code = ?', user.unit_code || 'DPC-UP3PKU');
      } else if (query.unit_code) {
        add('sk.unit_code = ?', String(query.unit_code).trim().toUpperCase());
      }
      if (query.q) {
        const like = `%${query.q.trim()}%`;
        params.push(like);
        const p = `$${params.length}`;
        conds.push(`(sk.agenda_no ILIKE ${p} OR sk.letter_no ILIKE ${p} OR sk.recipient ILIKE ${p} OR sk.subject ILIKE ${p})`);
      }
      if (query.status) add('sk.status = ?', query.status);
      if (query.priority) add('sk.priority = ?', query.priority);
      if (query.category) add('sk.category = ?', query.category);
      if (query.classification_code) add('sk.classification_code = ?', query.classification_code);
      if (query.fromDate) add('sk.letter_date >= ?', query.fromDate);
      if (query.toDate) add('sk.letter_date <= ?', query.toDate);
      return { whereSql: buildWhere(conds), params };
    };

    if (pathname === '/api/outgoing' && method === 'GET') {
      const { whereSql, params } = buildOutgoingFilter();
      const items = await qAll(
        db,
        `SELECT sk.*, f.original_name AS file_name, f.size_bytes AS file_size,
                cu.full_name AS created_by_name, au.full_name AS approved_by_name
         FROM surat_keluar sk
         LEFT JOIN files f ON f.id = sk.file_id
         LEFT JOIN users cu ON cu.id = sk.created_by
         LEFT JOIN users au ON au.id = sk.approved_by
         ${whereSql}
         ORDER BY sk.letter_date DESC, sk.id DESC`,
        params
      );
      return jsonRes(200, { items });
    }

    if (pathname === '/api/outgoing/next-number' && method === 'GET') {
      const org = await getOrgForUnitPg(db, user.unit_code);
      const letterDate = query.letter_date || new Date().toISOString().slice(0, 10);
      const unitCode = query.unit_code || user.unit_code || org.unit_code || 'DPC-UP3PKU';
      const classificationCode = query.classification_code || 'UMM';
      return jsonRes(200, await getNextOutgoingDetailsPg(db, letterDate, unitCode, classificationCode, org?.letter_no_format));
    }

    if (pathname === '/api/outgoing/export' && method === 'GET') {
      const { whereSql, params } = buildOutgoingFilter();
      const rows = await qAll(
        db,
        `SELECT sk.agenda_no, sk.letter_no, sk.letter_date, sk.classification_code, sk.recipient, sk.subject, sk.category, sk.priority, sk.status, sk.ttd_mode, sk.cap_mode
         FROM surat_keluar sk ${whereSql} ORDER BY sk.letter_date DESC, sk.id DESC`,
        params
      );
      return csvRes(
        'agenda-surat-keluar-sp-pln.csv',
        ['No. Agenda', 'Nomor Surat', 'Tanggal Surat', 'Kode Klasifikasi', 'Tujuan / Penerima', 'Perihal', 'Kategori', 'Sifat', 'Status', 'Mode TTD', 'Mode Cap'],
        rows.map((r) => [r.agenda_no, r.letter_no, r.letter_date, r.classification_code, r.recipient, r.subject, r.category, r.priority, r.status, r.ttd_mode, r.cap_mode])
      );
    }

    if (pathname === '/api/outgoing' && method === 'POST') {
      const { fields, files } = await parsePayload(req);
      const unitCode = String(user.unit_code || fields.unit_code || 'DPC-UP3PKU').trim().toUpperCase();
      const org = await getOrgForUnitPg(db, unitCode);
      const letterDate = String(fields.letter_date || new Date().toISOString().slice(0, 10)).trim();
      const classificationCode = String(fields.classification_code || 'UMM').trim().toUpperCase();
      const recipientType = fields.recipient_type === 'internal' ? 'internal' : 'eksternal';
      const recipientUnits = recipientType === 'internal' ? parseRecipientUnits(fields.recipient_units) : [];
      let recipient = String(fields.recipient || '').trim();
      if (recipientType === 'internal') {
        if (recipientUnits.length === 0) {
          return errRes(400, 'Pilih minimal satu Ketua DPD / Ketua DPC tujuan untuk penerima internal.');
        }
        if (!recipient) recipient = await buildInternalRecipientTextPg(db, recipientUnits);
      }
      const recipientAddress = String(fields.recipient_address || '').trim();
      const subject = String(fields.subject || '').trim();
      const category = String(fields.category || 'Umum').trim() || 'Umum';
      const priority = VALID_PRIORITIES.has(fields.priority) ? fields.priority : 'Biasa';
      const attachmentText = String(fields.attachment_text || '-').trim() || '-';
      const body = sanitizeRichHtml(fields.body || '');
      const tembusan = String(fields.tembusan || '').trim();
      const signerMode = VALID_SIGNER_MODES.has(fields.signer_mode) ? fields.signer_mode : org?.default_signer_mode || 'single';
      if (!recipient || !subject || !body) return errRes(400, 'Tujuan surat, perihal, dan isi surat wajib diisi.');
      if (fields.ttd_mode === 'digital' || fields.cap_mode === 'digital') {
        return errRes(400, 'TTD Digital dan Cap Digital hanya dapat dipilih setelah surat disetujui.');
      }

      const auto = await getNextOutgoingDetailsPg(db, letterDate, unitCode, classificationCode, org?.letter_no_format);
      const letterNo = String(fields.letter_no || '').trim() || auto.letterNo;
      if (await qOne(db, 'SELECT 1 FROM surat_keluar WHERE letter_no = $1', [letterNo])) {
        return errRes(409, `Nomor surat "${letterNo}" sudah digunakan.`);
      }
      const fileId = files.attachment ? await saveUploadedFileBlob(db, files.attachment, user.id) : null;
      const now = new Date().toISOString();
      const year = extractYear(letterDate);
      const created = await qOne(
        db,
        `INSERT INTO surat_keluar (
          agenda_no, letter_no, seq_number, year, unit_code, classification_code,
          letter_date, recipient, recipient_address, recipient_type, recipient_units,
          subject, category, priority, attachment_text, body, tembusan,
          signer_mode, signer_left_title, signer_left_name, signer_left_nip,
          signer_right_title, signer_right_name, signer_right_nip,
          ttd_mode, cap_mode, digital_sign_token,
          status, file_id, created_by, approved_by, approved_at, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,'manual','manual','','Menunggu Persetujuan',$25,$26,NULL,'',$27,$28)
        RETURNING *`,
        [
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
          String(fields.signer_left_title ?? '').trim(),
          String(fields.signer_left_name ?? '').trim(),
          String(fields.signer_left_nip ?? '').trim(),
          String(fields.signer_right_title ?? (org ? org.ketua_title : 'KETUA')).trim(),
          String(fields.signer_right_name ?? (org ? org.ketua_name : '')).trim(),
          String(fields.signer_right_nip ?? (org ? org.ketua_nip : '')).trim(),
          fileId,
          user.id,
          now,
          now,
        ]
      );
      await logAuditPg(db, user, 'CREATE', 'surat_keluar', created.id, `Buat surat keluar ${letterNo}: ${subject}`);
      return jsonRes(201, { item: created });
    }

    const outStatusMatch = pathname.match(/^\/api\/outgoing\/(\d+)\/status$/);
    if (outStatusMatch && method === 'POST') {
      const id = Number(outStatusMatch[1]);
      const existing = await qOne(db, 'SELECT * FROM surat_keluar WHERE id = $1', [id]);
      if (!existing || (user.role !== 'super_admin' && existing.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
        return errRes(404, 'Surat keluar tidak ditemukan.');
      }
      const body = await readJsonSafe(req);
      const nextStatus = String(body.status || '').trim();
      if (!VALID_OUT_STATUSES.has(nextStatus)) return errRes(400, 'Status surat keluar tidak valid.');
      if (APPROVED_STATUSES.has(existing.status) && !APPROVED_STATUSES.has(nextStatus)) {
        if (user.role !== 'super_admin') {
          return errRes(403, 'Surat yang sudah disetujui/terbit hanya dapat dikembalikan ke belum disetujui oleh Super Admin.');
        }
      }
      if (APPROVED_STATUSES.has(nextStatus) && !APPROVED_STATUSES.has(existing.status)) {
        if (user.role !== 'pimpinan' || user.unit_code !== existing.unit_code) {
          return errRes(403, 'Hanya Ketua unit masing-masing yang dapat menyetujui surat keluar untuk terbit.');
        }
      }
      const now = new Date().toISOString();
      const approvedBy = APPROVED_STATUSES.has(nextStatus) ? existing.approved_by || user.id : null;
      const approvedAt = APPROVED_STATUSES.has(nextStatus) ? existing.approved_at || now : '';
      const digitalSignToken = APPROVED_STATUSES.has(nextStatus) ? existing.digital_sign_token || makeSignToken(existing.year) : '';
      let ttdMode = existing.ttd_mode || 'manual';
      let capMode = existing.cap_mode || 'manual';
      if (!APPROVED_STATUSES.has(nextStatus)) {
        ttdMode = 'manual';
        capMode = 'manual';
      } else if (body.ttd_mode && VALID_SIGN_MODES.has(body.ttd_mode)) {
        ttdMode = body.ttd_mode;
        capMode = body.cap_mode && VALID_SIGN_MODES.has(body.cap_mode) ? body.cap_mode : ttdMode;
      }
      const updated = await qOne(
        db,
        `UPDATE surat_keluar SET status=$1, approved_by=$2, approved_at=$3, digital_sign_token=$4, ttd_mode=$5, cap_mode=$6, updated_at=$7
         WHERE id=$8 RETURNING *`,
        [nextStatus, approvedBy, approvedAt, digitalSignToken, ttdMode, capMode, now, id]
      );
      await syncOutgoingToInternalRecipientsPg(db, id);
      await logAuditPg(db, user, 'STATUS', 'surat_keluar', id, `Status ${existing.letter_no} -> ${nextStatus} (TTD: ${ttdMode}, Cap: ${capMode})`);
      return jsonRes(200, { item: updated });
    }

    const outSignMatch = pathname.match(/^\/api\/outgoing\/(\d+)\/signature-options$/);
    if (outSignMatch && method === 'POST') {
      const id = Number(outSignMatch[1]);
      const existing = await qOne(db, 'SELECT * FROM surat_keluar WHERE id = $1', [id]);
      if (!existing || (user.role !== 'super_admin' && existing.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
        return errRes(404, 'Surat keluar tidak ditemukan.');
      }
      if (!APPROVED_STATUSES.has(existing.status)) {
        return errRes(400, 'Pilihan TTD dan Cap (Manual/Digital) hanya tersedia setelah surat disetujui.');
      }
      if (user.role !== 'pimpinan' || user.unit_code !== existing.unit_code) {
        return errRes(403, 'Hanya Ketua unit masing-masing yang dapat mengubah mode tanda tangan surat.');
      }
      const body = await readJsonSafe(req);
      const ttdMode = body.ttd_mode !== undefined ? String(body.ttd_mode) : existing.ttd_mode;
      const capMode = body.cap_mode !== undefined ? String(body.cap_mode) : ttdMode;
      if (!VALID_SIGN_MODES.has(ttdMode) || !VALID_SIGN_MODES.has(capMode)) {
        return errRes(400, 'Mode TTD/Cap harus bernilai "manual" atau "digital".');
      }
      const digitalSignToken = existing.digital_sign_token || makeSignToken(existing.year);
      const updated = await qOne(
        db,
        'UPDATE surat_keluar SET ttd_mode=$1, cap_mode=$2, digital_sign_token=$3, updated_at=$4 WHERE id=$5 RETURNING *',
        [ttdMode, capMode, digitalSignToken, new Date().toISOString(), id]
      );
      await logAuditPg(db, user, 'SIGN_MODE', 'surat_keluar', id, `Opsi TTD=${ttdMode}, Cap=${capMode} untuk ${existing.letter_no}`);
      return jsonRes(200, { item: updated });
    }

    const outMatch = pathname.match(/^\/api\/outgoing\/(\d+)$/);
    if (outMatch) {
      const id = Number(outMatch[1]);
      if (method === 'GET') {
        const item = await qOne(
          db,
          `SELECT sk.*, f.original_name AS file_name, f.mime_type AS file_mime, f.size_bytes AS file_size,
                  cu.full_name AS created_by_name, au.full_name AS approved_by_name
           FROM surat_keluar sk
           LEFT JOIN files f ON f.id = sk.file_id
           LEFT JOIN users cu ON cu.id = sk.created_by
           LEFT JOIN users au ON au.id = sk.approved_by
           WHERE sk.id = $1`,
          [id]
        );
        if (!item || (user.role !== 'super_admin' && item.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
          return errRes(404, 'Surat keluar tidak ditemukan.');
        }
        return jsonRes(200, { item, org: await getOrgForUnitPg(db, item.unit_code) });
      }
      if (method === 'PUT') {
        const existing = await qOne(db, 'SELECT * FROM surat_keluar WHERE id = $1', [id]);
        if (!existing || (user.role !== 'super_admin' && existing.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
          return errRes(404, 'Surat keluar tidak ditemukan.');
        }
        if (APPROVED_STATUSES.has(existing.status)) {
          return errRes(403, 'Surat yang sudah disetujui/terbit tidak dapat diedit lagi. Gunakan Super Admin untuk mengembalikan status menjadi belum disetujui terlebih dahulu.');
        }
        const { fields, files } = await parsePayload(req);
        const letterNo = String(fields.letter_no ?? existing.letter_no).trim();
        if (letterNo !== existing.letter_no) {
          if (await qOne(db, 'SELECT id FROM surat_keluar WHERE letter_no = $1 AND id != $2', [letterNo, id])) {
            return errRes(409, `Nomor surat "${letterNo}" sudah digunakan.`);
          }
        }
        const letterDate = String(fields.letter_date ?? existing.letter_date).trim();
        const classificationCode = String(fields.classification_code ?? existing.classification_code).trim().toUpperCase();
        const recipientType = fields.recipient_type !== undefined
          ? (fields.recipient_type === 'internal' ? 'internal' : 'eksternal')
          : existing.recipient_type || 'eksternal';
        const recipientUnits = recipientType === 'internal'
          ? parseRecipientUnits(fields.recipient_units !== undefined ? fields.recipient_units : existing.recipient_units)
          : [];
        let recipient = String(fields.recipient ?? existing.recipient).trim();
        if (recipientType === 'internal') {
          if (recipientUnits.length === 0) return errRes(400, 'Pilih minimal satu Ketua DPD / Ketua DPC tujuan.');
          if (!recipient) recipient = await buildInternalRecipientTextPg(db, recipientUnits);
        }
        const subject = String(fields.subject ?? existing.subject).trim();
        const body = sanitizeRichHtml(fields.body ?? existing.body);
        if (!letterNo || !recipient || !subject || !body) {
          return errRes(400, 'Nomor surat, tujuan, perihal, dan isi surat wajib diisi.');
        }
        let fileId = existing.file_id;
        if (files.attachment) fileId = await saveUploadedFileBlob(db, files.attachment, user.id);
        const now = new Date().toISOString();
        const updated = await qOne(
          db,
          `UPDATE surat_keluar
           SET letter_no=$1, letter_date=$2, year=$3, classification_code=$4,
               recipient=$5, recipient_address=$6, recipient_type=$7, recipient_units=$8,
               subject=$9, category=$10, priority=$11, attachment_text=$12, body=$13, tembusan=$14,
               signer_mode=$15, signer_left_title=$16, signer_left_name=$17, signer_left_nip=$18,
               signer_right_title=$19, signer_right_name=$20, signer_right_nip=$21,
               file_id=$22, updated_at=$23
           WHERE id=$24 RETURNING *`,
          [
            letterNo,
            letterDate,
            extractYear(letterDate),
            classificationCode,
            recipient,
            String(fields.recipient_address ?? existing.recipient_address).trim(),
            recipientType,
            JSON.stringify(recipientUnits),
            subject,
            String(fields.category ?? existing.category).trim() || 'Umum',
            fields.priority !== undefined && VALID_PRIORITIES.has(fields.priority) ? fields.priority : existing.priority,
            String(fields.attachment_text ?? existing.attachment_text).trim() || '-',
            body,
            String(fields.tembusan ?? existing.tembusan).trim(),
            fields.signer_mode && VALID_SIGNER_MODES.has(fields.signer_mode) ? fields.signer_mode : existing.signer_mode,
            String(fields.signer_left_title ?? existing.signer_left_title).trim(),
            String(fields.signer_left_name ?? existing.signer_left_name).trim(),
            String(fields.signer_left_nip ?? existing.signer_left_nip).trim(),
            String(fields.signer_right_title ?? existing.signer_right_title).trim(),
            String(fields.signer_right_name ?? existing.signer_right_name).trim(),
            String(fields.signer_right_nip ?? existing.signer_right_nip).trim(),
            fileId,
            now,
            id,
          ]
        );
        await syncOutgoingToInternalRecipientsPg(db, id);
        await logAuditPg(db, user, 'UPDATE', 'surat_keluar', id, `Perbarui surat keluar ${letterNo}`);
        return jsonRes(200, { item: updated });
      }
      if (method === 'DELETE') {
        const existing = await qOne(db, 'SELECT * FROM surat_keluar WHERE id = $1', [id]);
        if (!existing || (user.role !== 'super_admin' && existing.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
          return errRes(404, 'Surat keluar tidak ditemukan.');
        }
        if (APPROVED_STATUSES.has(existing.status) && user.role !== 'super_admin') {
          return errRes(403, 'Surat yang sudah disetujui/terbit hanya dapat dihapus atau dikembalikan oleh Super Admin.');
        }
        if (user.role !== 'admin' && user.role !== 'pimpinan' && user.role !== 'super_admin') {
          return errRes(403, 'Hanya Ketua, Admin, atau Super Admin yang dapat menghapus surat keluar.');
        }
        await qExec(db, 'DELETE FROM surat_keluar WHERE id = $1', [id]);
        await logAuditPg(db, user, 'DELETE', 'surat_keluar', id, `Hapus surat keluar ${existing.letter_no}`);
        return jsonRes(200, { ok: true });
      }
    }

    // ==================== NOTULEN RAPAT ====================
    const buildNotulenFilter = () => {
      const conds = [];
      const params = [];
      const add = (expr, val) => {
        params.push(val);
        conds.push(expr.replace('?', `$${params.length}`));
      };
      if (user.role !== 'super_admin') add('n.unit_code = ?', user.unit_code || 'DPC-UP3PKU');
      if (query.q) {
        const like = `%${query.q.trim()}%`;
        params.push(like);
        const p = `$${params.length}`;
        conds.push(`(n.notulen_no ILIKE ${p} OR n.meeting_title ILIKE ${p} OR n.agenda ILIKE ${p} OR n.meeting_place ILIKE ${p})`);
      }
      if (query.status) add('n.status = ?', query.status);
      return { whereSql: buildWhere(conds), params };
    };

    if (pathname === '/api/notulen' && method === 'GET') {
      const { whereSql, params } = buildNotulenFilter();
      const items = await qAll(
        db,
        `SELECT n.*, cu.full_name AS created_by_name, au.full_name AS approved_by_name,
                (SELECT COUNT(*)::int FROM notulen_photos np WHERE np.notulen_id = n.id) AS photo_count
         FROM notulen_rapat n
         LEFT JOIN users cu ON cu.id = n.created_by
         LEFT JOIN users au ON au.id = n.approved_by
         ${whereSql}
         ORDER BY n.meeting_date DESC, n.id DESC`,
        params
      );
      return jsonRes(200, { items });
    }

    if (pathname === '/api/notulen/export' && method === 'GET') {
      const { whereSql, params } = buildNotulenFilter();
      const rows = await qAll(
        db,
        `SELECT n.notulen_no, n.meeting_title, n.meeting_date, n.meeting_time, n.meeting_place, n.agenda, n.presenter, n.note_taker, n.status
         FROM notulen_rapat n ${whereSql} ORDER BY n.meeting_date DESC, n.id DESC`,
        params
      );
      return csvRes(
        'daftar-notulen-rapat-sp-pln.csv',
        ['No. Notulen', 'Judul Rapat', 'Tanggal', 'Waktu', 'Tempat', 'Agenda', 'Presenter', 'Notulis', 'Status'],
        rows.map((r) => [r.notulen_no, r.meeting_title, r.meeting_date, r.meeting_time, r.meeting_place, r.agenda, r.presenter, r.note_taker, r.status])
      );
    }

    if (pathname === '/api/notulen' && method === 'POST') {
      const { fields, fileArrays } = await parsePayload(req);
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
        return errRes(400, 'Judul rapat, tanggal, tempat, agenda, dan pembahasan wajib diisi.');
      }
      if (fields.ttd_mode === 'digital' || fields.cap_mode === 'digital') {
        return errRes(400, 'TTD Digital dan Cap Digital hanya dapat dipilih setelah notulen disetujui.');
      }
      const notulenNo = await getNextNotulenNoPg(db, meetingDate);
      const now = new Date().toISOString();
      const created = await qOne(
        db,
        `INSERT INTO notulen_rapat (
          notulen_no, unit_code, meeting_title, meeting_date, meeting_time, meeting_place,
          attendees, note_taker, agenda, presenter, discussion,
          status, ttd_mode, cap_mode, digital_sign_token, created_by, approved_by, approved_at, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'Menunggu Persetujuan','manual','manual','',$12,NULL,'',$13,$14) RETURNING *`,
        [notulenNo, user.unit_code || 'DPC-UP3PKU', meetingTitle, meetingDate, meetingTime, meetingPlace, attendees, noteTaker, agenda, presenter, discussion, user.id, now, now]
      );
      const photos = fileArrays.photos || [];
      let sortOrder = 1;
      for (const pf of photos) {
        const fid = await saveUploadedFileBlob(db, pf, user.id);
        await qExec(db, 'INSERT INTO notulen_photos (notulen_id, file_id, caption, sort_order) VALUES ($1,$2,$3,$4)', [
          created.id,
          fid,
          '',
          sortOrder++,
        ]);
      }
      await logAuditPg(db, user, 'CREATE', 'notulen_rapat', created.id, `Buat notulen ${notulenNo}: ${meetingTitle}`);
      return jsonRes(201, { item: created });
    }

    const notPhotoMatch = pathname.match(/^\/api\/notulen\/(\d+)\/photos\/(\d+)$/);
    if (notPhotoMatch && method === 'DELETE') {
      const notulenId = Number(notPhotoMatch[1]);
      const photoId = Number(notPhotoMatch[2]);
      const row = await qOne(db, 'SELECT id FROM notulen_photos WHERE id = $1 AND notulen_id = $2', [photoId, notulenId]);
      if (!row) return errRes(404, 'Foto dokumentasi tidak ditemukan.');
      await qExec(db, 'DELETE FROM notulen_photos WHERE id = $1', [photoId]);
      return jsonRes(200, { ok: true });
    }

    const notStatusMatch = pathname.match(/^\/api\/notulen\/(\d+)\/status$/);
    if (notStatusMatch && method === 'POST') {
      const id = Number(notStatusMatch[1]);
      const existing = await qOne(db, 'SELECT * FROM notulen_rapat WHERE id = $1', [id]);
      if (!existing || (user.role !== 'super_admin' && existing.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
        return errRes(404, 'Notulen rapat tidak ditemukan.');
      }
      const body = await readJsonSafe(req);
      const nextStatus = String(body.status || '').trim();
      if (!VALID_NOT_STATUSES.has(nextStatus)) return errRes(400, 'Status notulen tidak valid.');
      if (NOT_APPROVED_STATUSES.has(existing.status) && !NOT_APPROVED_STATUSES.has(nextStatus)) {
        if (user.role !== 'super_admin') return errRes(403, 'Notulen yang sudah disetujui hanya dapat dikembalikan ke belum disetujui oleh Super Admin.');
      }
      if (NOT_APPROVED_STATUSES.has(nextStatus) && !NOT_APPROVED_STATUSES.has(existing.status)) {
        if (user.role !== 'pimpinan' || user.unit_code !== existing.unit_code) {
          return errRes(403, 'Hanya Ketua unit masing-masing yang dapat menyetujui notulen.');
        }
      }
      const now = new Date().toISOString();
      const year = extractYear(existing.meeting_date);
      const approvedBy = NOT_APPROVED_STATUSES.has(nextStatus) ? existing.approved_by || user.id : null;
      const approvedAt = NOT_APPROVED_STATUSES.has(nextStatus) ? existing.approved_at || now : '';
      const digitalSignToken = NOT_APPROVED_STATUSES.has(nextStatus) ? existing.digital_sign_token || makeSignToken(year, 'SPPLN-NOT') : '';
      let ttdMode = existing.ttd_mode || 'manual';
      let capMode = existing.cap_mode || 'manual';
      if (!NOT_APPROVED_STATUSES.has(nextStatus)) {
        ttdMode = 'manual';
        capMode = 'manual';
      } else if (body.ttd_mode && VALID_SIGN_MODES.has(body.ttd_mode)) {
        ttdMode = body.ttd_mode;
        capMode = body.cap_mode && VALID_SIGN_MODES.has(body.cap_mode) ? body.cap_mode : ttdMode;
      }
      const updated = await qOne(
        db,
        `UPDATE notulen_rapat SET status=$1, approved_by=$2, approved_at=$3, digital_sign_token=$4, ttd_mode=$5, cap_mode=$6, updated_at=$7
         WHERE id=$8 RETURNING *`,
        [nextStatus, approvedBy, approvedAt, digitalSignToken, ttdMode, capMode, now, id]
      );
      await logAuditPg(db, user, 'STATUS', 'notulen_rapat', id, `Status ${existing.notulen_no} -> ${nextStatus}`);
      return jsonRes(200, { item: updated });
    }

    const notSignMatch = pathname.match(/^\/api\/notulen\/(\d+)\/signature-options$/);
    if (notSignMatch && method === 'POST') {
      const id = Number(notSignMatch[1]);
      const existing = await qOne(db, 'SELECT * FROM notulen_rapat WHERE id = $1', [id]);
      if (!existing || (user.role !== 'super_admin' && existing.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
        return errRes(404, 'Notulen rapat tidak ditemukan.');
      }
      if (!NOT_APPROVED_STATUSES.has(existing.status)) return errRes(400, 'Mode TTD hanya dapat dipilih setelah notulen disetujui.');
      if (user.role !== 'pimpinan' || user.unit_code !== existing.unit_code) {
        return errRes(403, 'Hanya Ketua unit masing-masing yang dapat mengubah mode TTD notulen.');
      }
      const body = await readJsonSafe(req);
      const ttdMode = body.ttd_mode !== undefined ? String(body.ttd_mode) : existing.ttd_mode;
      const capMode = body.cap_mode !== undefined ? String(body.cap_mode) : ttdMode;
      if (!VALID_SIGN_MODES.has(ttdMode) || !VALID_SIGN_MODES.has(capMode)) return errRes(400, 'Mode TTD/Cap harus "manual" atau "digital".');
      const digitalSignToken = existing.digital_sign_token || makeSignToken(extractYear(existing.meeting_date), 'SPPLN-NOT');
      const updated = await qOne(
        db,
        'UPDATE notulen_rapat SET ttd_mode=$1, cap_mode=$2, digital_sign_token=$3, updated_at=$4 WHERE id=$5 RETURNING *',
        [ttdMode, capMode, digitalSignToken, new Date().toISOString(), id]
      );
      return jsonRes(200, { item: updated });
    }

    const notMatch = pathname.match(/^\/api\/notulen\/(\d+)$/);
    if (notMatch) {
      const id = Number(notMatch[1]);
      if (method === 'GET') {
        const item = await qOne(
          db,
          `SELECT n.*, cu.full_name AS created_by_name, au.full_name AS approved_by_name
           FROM notulen_rapat n
           LEFT JOIN users cu ON cu.id = n.created_by
           LEFT JOIN users au ON au.id = n.approved_by
           WHERE n.id = $1`,
          [id]
        );
        if (!item || (user.role !== 'super_admin' && item.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
          return errRes(404, 'Notulen rapat tidak ditemukan.');
        }
        const photos = await qAll(
          db,
          `SELECT np.id, np.file_id, np.caption, np.sort_order, f.original_name AS file_name
           FROM notulen_photos np JOIN files f ON f.id = np.file_id
           WHERE np.notulen_id = $1 ORDER BY np.sort_order ASC, np.id ASC`,
          [id]
        );
        return jsonRes(200, { item, photos, org: await getOrgForUnitPg(db, item.unit_code) });
      }
      if (method === 'PUT') {
        const existing = await qOne(db, 'SELECT * FROM notulen_rapat WHERE id = $1', [id]);
        if (!existing || (user.role !== 'super_admin' && existing.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
          return errRes(404, 'Notulen rapat tidak ditemukan.');
        }
        if (NOT_APPROVED_STATUSES.has(existing.status)) {
          return errRes(403, 'Notulen yang sudah disetujui/terbit tidak dapat diedit lagi kecuali dikembalikan oleh Super Admin.');
        }
        const { fields, fileArrays } = await parsePayload(req);
        const meetingTitle = String(fields.meeting_title ?? existing.meeting_title).trim();
        const meetingDate = String(fields.meeting_date ?? existing.meeting_date).trim();
        const meetingPlace = String(fields.meeting_place ?? existing.meeting_place).trim();
        const agenda = String(fields.agenda ?? existing.agenda).trim();
        const discussion = sanitizeRichHtml(fields.discussion ?? existing.discussion);
        if (!meetingTitle || !meetingDate || !meetingPlace || !agenda || !discussion) {
          return errRes(400, 'Judul rapat, tanggal, tempat, agenda, dan pembahasan wajib diisi.');
        }
        const now = new Date().toISOString();
        const updated = await qOne(
          db,
          `UPDATE notulen_rapat SET meeting_title=$1, meeting_date=$2, meeting_time=$3, meeting_place=$4,
           attendees=$5, note_taker=$6, agenda=$7, presenter=$8, discussion=$9, updated_at=$10 WHERE id=$11 RETURNING *`,
          [
            meetingTitle,
            meetingDate,
            String(fields.meeting_time ?? existing.meeting_time).trim(),
            meetingPlace,
            String(fields.attendees ?? existing.attendees).trim(),
            String(fields.note_taker ?? existing.note_taker).trim(),
            agenda,
            String(fields.presenter ?? existing.presenter).trim(),
            discussion,
            now,
            id,
          ]
        );
        const photos = fileArrays.photos || [];
        if (photos.length > 0) {
          const maxRow = await qOne(db, 'SELECT COALESCE(MAX(sort_order), 0)::int AS m FROM notulen_photos WHERE notulen_id = $1', [id]);
          let sortOrder = (maxRow?.m || 0) + 1;
          for (const pf of photos) {
            const fid = await saveUploadedFileBlob(db, pf, user.id);
            await qExec(db, 'INSERT INTO notulen_photos (notulen_id, file_id, caption, sort_order) VALUES ($1,$2,$3,$4)', [
              id,
              fid,
              '',
              sortOrder++,
            ]);
          }
        }
        await logAuditPg(db, user, 'UPDATE', 'notulen_rapat', id, `Perbarui notulen ${existing.notulen_no}`);
        return jsonRes(200, { item: updated });
      }
      if (method === 'DELETE') {
        const existing = await qOne(db, 'SELECT * FROM notulen_rapat WHERE id = $1', [id]);
        if (!existing || (user.role !== 'super_admin' && existing.unit_code !== (user.unit_code || 'DPC-UP3PKU'))) {
          return errRes(404, 'Notulen rapat tidak ditemukan.');
        }
        if (NOT_APPROVED_STATUSES.has(existing.status) && user.role !== 'super_admin') {
          return errRes(403, 'Notulen yang sudah disetujui hanya dapat dihapus atau dikembalikan oleh Super Admin.');
        }
        if (user.role !== 'admin' && user.role !== 'pimpinan' && user.role !== 'super_admin') {
          return errRes(403, 'Hanya Ketua, Admin, atau Super Admin yang dapat menghapus notulen rapat.');
        }
        await qExec(db, 'DELETE FROM notulen_rapat WHERE id = $1', [id]);
        await logAuditPg(db, user, 'DELETE', 'notulen_rapat', id, `Hapus notulen ${existing.notulen_no}`);
        return jsonRes(200, { ok: true });
      }
    }

    // ==================== ARSIP BERKAS PENTING ====================
    const canModifyArchive = (u, a) => {
      if (!u || !a) return false;
      if (u.role === 'super_admin') return true;
      if (a.uploaded_by && a.uploaded_by === u.id) return true;
      return (u.role === 'pimpinan' || u.role === 'admin') && (u.unit_code || 'DPC-UP3PKU') === a.unit_code;
    };

    if (pathname === '/api/archives' && method === 'GET') {
      const conds = [];
      const params = [];
      const add = (expr, val) => {
        params.push(val);
        conds.push(expr.replace('?', `$${params.length}`));
      };
      if (user.role !== 'super_admin') {
        params.push(user.unit_code || 'DPC-UP3PKU');
        conds.push(`(a.scope = 'semua_unit' OR a.unit_code = $${params.length})`);
      }
      if (query.q) {
        const like = `%${query.q.trim()}%`;
        params.push(like);
        const p = `$${params.length}`;
        conds.push(`(a.archive_no ILIKE ${p} OR a.title ILIKE ${p} OR a.doc_number ILIKE ${p} OR a.issuer ILIKE ${p} OR a.description ILIKE ${p})`);
      }
      if (query.category) add('a.category = ?', query.category);
      if (query.scope && VALID_ARCHIVE_SCOPES.has(query.scope)) add('a.scope = ?', query.scope);

      const items = await qAll(
        db,
        `SELECT a.*, f.original_name AS file_name, f.mime_type AS file_mime, f.size_bytes AS file_size,
                u.full_name AS uploaded_by_name, u.jabatan AS uploaded_by_jabatan, ou.short_label AS unit_label
         FROM arsip_dokumen a
         JOIN files f ON f.id = a.file_id
         LEFT JOIN users u ON u.id = a.uploaded_by
         LEFT JOIN org_units ou ON ou.unit_code = a.unit_code
         ${buildWhere(conds)}
         ORDER BY a.doc_date DESC, a.id DESC`,
        params
      );
      return jsonRes(200, { items });
    }

    if (pathname === '/api/archives' && method === 'POST') {
      const { fields, files } = await parsePayload(req);
      const uploadFile = files.file || files.attachment;
      const title = String(fields.title || '').trim();
      const category = String(fields.category || 'Surat Keputusan (SK)').trim() || 'Surat Keputusan (SK)';
      const docNumber = String(fields.doc_number || '').trim();
      const docDate = String(fields.doc_date || new Date().toISOString().slice(0, 10)).trim();
      const issuer = String(fields.issuer || '').trim();
      const scope = VALID_ARCHIVE_SCOPES.has(fields.scope) ? fields.scope : 'semua_unit';
      const description = String(fields.description || '').trim();
      if (!title) return errRes(400, 'Judul berkas arsip wajib diisi.');
      if (!uploadFile) return errRes(400, 'File berkas (PDF, gambar, atau DOC/DOCX) wajib diunggah.');

      const fileId = await saveUploadedFileBlob(db, uploadFile, user.id);
      const archiveNo = await getNextArchiveNoPg(db, docDate);
      const now = new Date().toISOString();
      const created = await qOne(
        db,
        `INSERT INTO arsip_dokumen (
          archive_no, title, category, doc_number, doc_date, issuer, scope, unit_code, description,
          file_id, uploaded_by, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [archiveNo, title, category, docNumber, docDate, issuer, scope, user.unit_code || 'DPC-UP3PKU', description, fileId, user.id, now, now]
      );
      await logAuditPg(db, user, 'CREATE', 'arsip_dokumen', created.id, `Arsipkan berkas ${archiveNo}: ${title} (${category})`);
      const withFile = await qOne(
        db,
        'SELECT a.*, f.original_name AS file_name, f.mime_type AS file_mime, f.size_bytes AS file_size FROM arsip_dokumen a JOIN files f ON f.id = a.file_id WHERE a.id = $1',
        [created.id]
      );
      return jsonRes(201, { item: withFile });
    }

    const archiveMatch = pathname.match(/^\/api\/archives\/(\d+)$/);
    if (archiveMatch) {
      const id = Number(archiveMatch[1]);
      const existing = await qOne(db, 'SELECT * FROM arsip_dokumen WHERE id = $1', [id]);
      if (!existing) return errRes(404, 'Berkas arsip tidak ditemukan.');
      if (!canModifyArchive(user, existing)) return errRes(403, 'Anda tidak memiliki izin mengubah/menghapus berkas arsip ini.');
      if (method === 'PUT') {
        const { fields, files } = await parsePayload(req);
        const uploadFile = files.file || files.attachment;
        const title = String(fields.title ?? existing.title).trim();
        if (!title) return errRes(400, 'Judul berkas arsip wajib diisi.');
        let fileId = existing.file_id;
        if (uploadFile) fileId = await saveUploadedFileBlob(db, uploadFile, user.id);
        await qExec(
          db,
          'UPDATE arsip_dokumen SET title=$1, category=$2, doc_number=$3, doc_date=$4, issuer=$5, scope=$6, description=$7, file_id=$8, updated_at=$9 WHERE id=$10',
          [
            title,
            String(fields.category ?? existing.category).trim() || existing.category,
            String(fields.doc_number ?? existing.doc_number).trim(),
            String(fields.doc_date ?? existing.doc_date).trim(),
            String(fields.issuer ?? existing.issuer).trim(),
            fields.scope !== undefined && VALID_ARCHIVE_SCOPES.has(fields.scope) ? fields.scope : existing.scope,
            String(fields.description ?? existing.description).trim(),
            fileId,
            new Date().toISOString(),
            id,
          ]
        );
        await logAuditPg(db, user, 'UPDATE', 'arsip_dokumen', id, `Perbarui arsip ${existing.archive_no}: ${title}`);
        const updated = await qOne(
          db,
          'SELECT a.*, f.original_name AS file_name, f.mime_type AS file_mime, f.size_bytes AS file_size FROM arsip_dokumen a JOIN files f ON f.id = a.file_id WHERE a.id = $1',
          [id]
        );
        return jsonRes(200, { item: updated });
      }
      if (method === 'DELETE') {
        await qExec(db, 'DELETE FROM arsip_dokumen WHERE id = $1', [id]);
        await logAuditPg(db, user, 'DELETE', 'arsip_dokumen', id, `Hapus arsip ${existing.archive_no}: ${existing.title}`);
        return jsonRes(200, { ok: true });
      }
    }

    // ==================== TEMPLATES ====================
    if (pathname === '/api/templates' && method === 'GET') {
      return jsonRes(200, { items: await qAll(db, 'SELECT * FROM surat_templates ORDER BY id ASC') });
    }
    if (pathname === '/api/templates' && method === 'POST') {
      if (user.role !== 'admin' && user.role !== 'super_admin') return errRes(403, 'Khusus Admin/Super Admin.');
      const body = await readJsonSafe(req);
      const name = String(body.name || '').trim();
      const defaultSubject = String(body.default_subject || '').trim();
      const bodyTemplate = String(body.body_template || '').trim();
      if (!name || !defaultSubject || !bodyTemplate) return errRes(400, 'Nama template, perihal default, dan isi template wajib diisi.');
      const item = await qOne(
        db,
        `INSERT INTO surat_templates (name, classification_code, category, default_subject, default_attachment, body_template, default_tembusan)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [
          name,
          String(body.classification_code || 'UMM').trim().toUpperCase(),
          String(body.category || 'Umum').trim(),
          defaultSubject,
          String(body.default_attachment || '-').trim(),
          bodyTemplate,
          String(body.default_tembusan || '').trim(),
        ]
      );
      await logAuditPg(db, user, 'CREATE', 'surat_template', item.id, `Tambah template surat: ${name}`);
      return jsonRes(201, { item });
    }

    // ==================== USERS ====================
    if (pathname === '/api/users/directory' && method === 'GET') {
      const items = await qAll(
        db,
        'SELECT id, username, full_name, nip, jabatan, bidang, role, unit_code FROM users WHERE is_active = 1 ORDER BY unit_code ASC, role DESC, full_name ASC'
      );
      return jsonRes(200, { items, units: await listOrgUnitsWithKetuaPg(db) });
    }

    if (pathname === '/api/users' && method === 'GET') {
      if (user.role !== 'admin' && user.role !== 'super_admin') return errRes(403, 'Akses ditolak. Khusus Admin / Super Admin.');
      const items = await qAll(db, 'SELECT id, username, full_name, nip, jabatan, bidang, role, unit_code, is_active, created_at, updated_at FROM users ORDER BY unit_code ASC, id ASC');
      return jsonRes(200, { items, units: await listOrgUnitsWithKetuaPg(db) });
    }

    if (pathname === '/api/users' && method === 'POST') {
      if (user.role !== 'admin' && user.role !== 'super_admin') return errRes(403, 'Akses ditolak.');
      const body = await readJsonSafe(req);
      const username = String(body.username || '').trim().toLowerCase();
      const password = String(body.password || '');
      const fullName = String(body.full_name || '').trim();
      const nip = String(body.nip || '').trim();
      const jabatan = String(body.jabatan || '').trim();
      const bidang = String(body.bidang || 'Kesekretariatan').trim();
      const role = VALID_ROLES.has(body.role) ? body.role : 'pengurus';
      const unitCode = String(body.unit_code || user.unit_code || 'DPC-UP3PKU').trim().toUpperCase();
      if (role === 'super_admin' && user.role !== 'super_admin') return errRes(403, 'Hanya Super Admin yang dapat membuat akun Super Admin.');
      if (!username || !/^[a-z0-9._-]{3,32}$/.test(username)) return errRes(400, 'Username harus 3-32 karakter valid.');
      if (password.length < 6) return errRes(400, 'Password minimal 6 karakter.');
      if (!fullName || !jabatan) return errRes(400, 'Nama lengkap dan jabatan wajib diisi.');
      if (!(await qOne(db, 'SELECT 1 FROM org_units WHERE unit_code = $1', [unitCode]))) return errRes(400, 'Unit organisasi tidak dikenal.');
      if (await qOne(db, 'SELECT 1 FROM users WHERE lower(username) = $1', [username])) return errRes(409, `Username "${username}" sudah terdaftar.`);
      const now = new Date().toISOString();
      const created = await qOne(
        db,
        `INSERT INTO users (username, password_hash, full_name, nip, jabatan, bidang, role, unit_code, is_active, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9,$10)
         RETURNING id, username, full_name, nip, jabatan, bidang, role, unit_code, is_active, created_at`,
        [username, hashPassword(password), fullName, nip, jabatan, bidang, role, unitCode, now, now]
      );
      await logAuditPg(db, user, 'CREATE', 'user', created.id, `Tambah pengguna ${username} (${role} - ${unitCode})`);
      return jsonRes(201, { item: created });
    }

    const userMatch = pathname.match(/^\/api\/users\/(\d+)$/);
    if (userMatch && method === 'PUT') {
      if (user.role !== 'admin' && user.role !== 'super_admin') return errRes(403, 'Akses ditolak.');
      const id = Number(userMatch[1]);
      const existing = await qOne(db, 'SELECT * FROM users WHERE id = $1', [id]);
      if (!existing) return errRes(404, 'Pengguna tidak ditemukan.');
      if (existing.role === 'super_admin' && user.role !== 'super_admin') return errRes(403, 'Hanya Super Admin yang dapat mengubah akun Super Admin.');
      const body = await readJsonSafe(req);
      const role = body.role !== undefined && VALID_ROLES.has(body.role) ? body.role : existing.role;
      if (role === 'super_admin' && user.role !== 'super_admin') return errRes(403, 'Hanya Super Admin yang dapat menetapkan role Super Admin.');
      const unitCode = body.unit_code !== undefined ? String(body.unit_code || '').trim().toUpperCase() : existing.unit_code;
      if (!(await qOne(db, 'SELECT 1 FROM org_units WHERE unit_code = $1', [unitCode]))) return errRes(400, 'Unit organisasi tidak dikenal.');
      const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : existing.is_active;
      if (id === user.id && isActive === 0) return errRes(400, 'Anda tidak dapat menonaktifkan akun Anda sendiri.');
      let passwordHash = existing.password_hash;
      if (body.new_password) {
        if (String(body.new_password).length < 6) return errRes(400, 'Password baru minimal 6 karakter.');
        passwordHash = hashPassword(String(body.new_password));
        await qExec(db, 'DELETE FROM sessions WHERE user_id = $1', [id]);
      }
      if (isActive === 0) await qExec(db, 'DELETE FROM sessions WHERE user_id = $1', [id]);
      const updated = await qOne(
        db,
        `UPDATE users SET full_name=$1, nip=$2, jabatan=$3, bidang=$4, role=$5, unit_code=$6, is_active=$7, password_hash=$8, updated_at=$9
         WHERE id=$10 RETURNING id, username, full_name, nip, jabatan, bidang, role, unit_code, is_active, created_at, updated_at`,
        [
          String(body.full_name ?? existing.full_name).trim(),
          String(body.nip ?? existing.nip).trim(),
          String(body.jabatan ?? existing.jabatan).trim(),
          String(body.bidang ?? existing.bidang).trim(),
          role,
          unitCode,
          isActive,
          passwordHash,
          new Date().toISOString(),
          id,
        ]
      );
      await logAuditPg(db, user, 'UPDATE', 'user', id, `Perbarui akun ${existing.username}`);
      return jsonRes(200, { item: updated });
    }

    // ==================== SETTINGS, ASSETS, AUDIT & FILES ====================
    if (pathname === '/api/settings' && method === 'GET') {
      return jsonRes(200, { org: await getOrgForUnitPg(db, user.unit_code) });
    }

    if (pathname === '/api/settings' && method === 'PUT') {
      if (user.role !== 'admin' && user.role !== 'super_admin') return errRes(403, 'Hanya Admin atau Super Admin yang dapat mengubah kop surat.');
      const existing = await qOne(db, 'SELECT * FROM org_settings WHERE id = 1');
      const body = await readJsonSafe(req);
      const orgName = String(body.org_name ?? existing.org_name).trim();
      const orgLevel = String(body.org_level ?? existing.org_level).trim();
      const unitName = String(body.unit_name ?? existing.unit_name ?? '').trim();
      const unitCode = String(body.unit_code ?? existing.unit_code).trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
      const address = String(body.address ?? existing.address).trim();
      const city = String(body.city ?? existing.city).trim();
      const ketuaName = String(body.ketua_name ?? existing.ketua_name).trim();
      const ketuaTitle = String(body.ketua_title ?? existing.ketua_title).trim();
      if (!orgName || !orgLevel || !unitCode || !address) return errRes(400, 'Nama organisasi, tingkatan, kode unit, dan alamat wajib diisi.');
      const now = new Date().toISOString();
      await qExec(
        db,
        `UPDATE org_settings SET org_name=$1, org_level=$2, unit_name=$3, unit_code=$4, letter_no_format=$5,
         address=$6, phone=$7, email=$8, website=$9, city=$10,
         ketua_name=$11, ketua_title=$12, ketua_nip=$13,
         sekretaris_name=$14, sekretaris_title=$15, sekretaris_nip=$16,
         default_signer_mode=$17, updated_at=$18 WHERE id = 1`,
        [
          orgName,
          orgLevel,
          unitName,
          unitCode,
          String(body.letter_no_format ?? existing.letter_no_format ?? '{SEQ}/{UNIT}/SP-PLN/{ROMAN}/{YEAR}').trim(),
          address,
          String(body.phone ?? existing.phone).trim(),
          String(body.email ?? existing.email).trim(),
          String(body.website ?? existing.website).trim(),
          city,
          ketuaName,
          ketuaTitle,
          String(body.ketua_nip ?? existing.ketua_nip).trim(),
          String(body.sekretaris_name ?? existing.sekretaris_name).trim(),
          String(body.sekretaris_title ?? existing.sekretaris_title).trim(),
          String(body.sekretaris_nip ?? existing.sekretaris_nip).trim(),
          body.default_signer_mode === 'dual' ? 'dual' : 'single',
          now,
        ]
      );
      await qExec(
        db,
        'UPDATE org_units SET org_level=$1, org_name=$2, unit_name=$3, address=$4, city=$5, ketua_title=$6, ketua_name=$7 WHERE unit_code=$8',
        [orgLevel, orgName, unitName, address, city, ketuaTitle, ketuaName, unitCode]
      );
      await logAuditPg(db, user, 'UPDATE', 'org_settings', 1, `Perbarui profil organisasi (${unitCode})`);
      return jsonRes(200, { org: await getOrgForUnitPg(db, user.unit_code || unitCode) });
    }

    if (pathname === '/api/settings/assets' && method === 'POST') {
      if (user.role !== 'admin' && user.role !== 'pimpinan' && user.role !== 'super_admin') {
        return errRes(403, 'Hanya Admin, Super Admin, atau Pimpinan yang dapat mengunggah aset organisasi.');
      }
      const { fields, files } = await parsePayload(req);
      let assetType = String(fields.asset_type || '').trim();
      let fileId = null;
      if (files.file) {
        fileId = await saveUploadedFileBlob(db, files.file, user.id);
      } else if (fields.data_url) {
        const match = String(fields.data_url).trim().match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
        if (!match) return errRes(400, 'Format gambar tidak valid.');
        const ext = `.${match[1] === 'jpeg' ? 'jpg' : match[1]}`;
        fileId = await saveUploadedFileBlob(
          db,
          { originalName: `${assetType}-${Date.now()}${ext}`, mimeType: `image/${match[1]}`, buffer: Buffer.from(match[2], 'base64') },
          user.id
        );
      } else {
        return errRes(400, 'Berkas gambar tidak ditemukan.');
      }
      const colMap = { signature: 'signature_file_id', stamp: 'stamp_file_id', logo_right: 'logo_right_file_id' };
      const col = colMap[assetType];
      if (!col) return errRes(400, 'Jenis aset harus signature, stamp, atau logo_right.');
      await qExec(db, `UPDATE org_settings SET ${col} = $1, updated_at = $2 WHERE id = 1`, [fileId, new Date().toISOString()]);
      await logAuditPg(db, user, 'UPLOAD_ASSET', 'org_settings', 1, `Unggah aset ${assetType} (file #${fileId})`);
      return jsonRes(200, { org: await getOrgForUnitPg(db, user.unit_code), file_id: fileId });
    }

    const assetDelMatch = pathname.match(/^\/api\/settings\/assets\/(signature|stamp|logo_right)$/);
    if (assetDelMatch && method === 'DELETE') {
      if (user.role !== 'admin' && user.role !== 'pimpinan' && user.role !== 'super_admin') return errRes(403, 'Akses ditolak.');
      const colMap = { signature: 'signature_file_id', stamp: 'stamp_file_id', logo_right: 'logo_right_file_id' };
      const col = colMap[assetDelMatch[1]];
      await qExec(db, `UPDATE org_settings SET ${col} = NULL, updated_at = $1 WHERE id = 1`, [new Date().toISOString()]);
      await logAuditPg(db, user, 'DELETE_ASSET', 'org_settings', 1, `Hapus aset ${assetDelMatch[1]}`);
      return jsonRes(200, { org: await getOrgForUnitPg(db, user.unit_code) });
    }

    if (pathname === '/api/audit-logs' && method === 'GET') {
      const limit = Math.min(200, Math.max(10, Number(query.limit) || 60));
      const conds = [];
      const params = [];
      if (query.entity_type) {
        params.push(query.entity_type);
        conds.push(`entity_type = $${params.length}`);
      }
      if (query.entity_id) {
        params.push(Number(query.entity_id));
        conds.push(`entity_id = $${params.length}`);
      }
      params.push(limit);
      const items = await qAll(db, `SELECT * FROM audit_logs ${buildWhere(conds)} ORDER BY id DESC LIMIT $${params.length}`, params);
      return jsonRes(200, { items });
    }

    const fileMatch = pathname.match(/^\/api\/files\/(\d+)$/);
    if (fileMatch && method === 'GET') {
      const file = await qOne(db, 'SELECT * FROM files WHERE id = $1', [Number(fileMatch[1])]);
      if (!file) return errRes(404, 'File lampiran tidak ditemukan.');
      const buf = await readUploadedFileBlob(file.stored_name);
      if (buf === null) return errRes(404, 'Berkas fisik tidak ditemukan di penyimpanan Netlify Blobs.');
      const inlineTypes = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
      const disposition = inlineTypes.has(file.mime_type) ? 'inline' : 'attachment';
      return new Response(buf, {
        status: 200,
        headers: {
          'Content-Type': file.mime_type,
          'Content-Disposition': `${disposition}; filename="${file.original_name}"`,
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    return errRes(404, 'Endpoint tidak ditemukan.');
  } catch (err) {
    const status = err.statusCode || 500;
    const message = status >= 500 ? 'Terjadi kesalahan internal pada server.' : err.message;
    if (status >= 500) console.error('[Netlify API Error]', err);
    return errRes(status, message);
  }
};

export const config = {
  path: '/api/*',
};
