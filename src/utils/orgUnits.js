'use strict';

const { getNextIncomingAgendaNo } = require('./letterNumber');

const APPROVED_STATUSES = new Set(['Disetujui', 'Terkirim', 'Diarsipkan']);

function canReceiveIncomingDirectly(user) {
  if (!user) return false;
  if (user.role === 'super_admin' || user.role === 'pimpinan' || user.role === 'admin') {
    return true;
  }
  const uname = String(user.username || '').toLowerCase();
  const jabatan = String(user.jabatan || '').toLowerCase();
  return uname.startsWith('sekretariat_') || /\bsekretariat\b/.test(jabatan);
}

function getOrgForUnit(db, unitCode) {
  const baseOrg = db.prepare('SELECT * FROM org_settings WHERE id = 1').get() || {};
  const targetCode = String(unitCode || baseOrg.unit_code || 'DPC-UP3PKU').trim().toUpperCase();
  const unit = db.prepare('SELECT * FROM org_units WHERE unit_code = ?').get(targetCode);
  if (!unit) {
    return baseOrg;
  }

  const ketuaUser = db.prepare(`
    SELECT id, full_name, nip, jabatan
    FROM users
    WHERE unit_code = ? AND role = 'pimpinan' AND is_active = 1
    ORDER BY id ASC LIMIT 1
  `).get(targetCode);

  const isPrimaryOrg = baseOrg.unit_code === targetCode;
  return {
    ...baseOrg,
    unit_code: unit.unit_code,
    short_label: unit.short_label,
    org_level: isPrimaryOrg ? (baseOrg.org_level || unit.org_level) : unit.org_level,
    org_name: isPrimaryOrg ? (baseOrg.org_name || unit.org_name) : unit.org_name,
    unit_name: isPrimaryOrg ? (baseOrg.unit_name || unit.unit_name) : unit.unit_name,
    address: isPrimaryOrg ? (baseOrg.address || unit.address) : unit.address,
    city: isPrimaryOrg ? (baseOrg.city || unit.city) : unit.city,
    ketua_title: unit.ketua_title || baseOrg.ketua_title || 'KETUA',
    ketua_name: (ketuaUser && ketuaUser.full_name) || (isPrimaryOrg ? baseOrg.ketua_name : unit.ketua_name) || '',
    ketua_nip: (ketuaUser && ketuaUser.nip) || (isPrimaryOrg ? baseOrg.ketua_nip : '') || '',
  };
}

function listOrgUnitsWithKetua(db) {
  const units = db.prepare('SELECT * FROM org_units ORDER BY sort_order ASC, unit_code ASC').all();
  const ketuas = db.prepare(`
    SELECT id, username, full_name, nip, jabatan, unit_code
    FROM users
    WHERE role = 'pimpinan' AND is_active = 1
    ORDER BY id ASC
  `).all();

  const ketuaByUnit = new Map();
  for (const k of ketuas) {
    if (!ketuaByUnit.has(k.unit_code)) {
      ketuaByUnit.set(k.unit_code, k);
    }
  }

  return units.map((u) => {
    const k = ketuaByUnit.get(u.unit_code);
    const prefix = u.org_level === 'DEWAN PIMPINAN DAERAH' ? 'Ketua DPD SP PLN' : 'Ketua DPC SP PLN';
    return {
      ...u,
      recipient_label: `${prefix} ${u.unit_name}`,
      ketua_user_id: k ? k.id : null,
      ketua_username: k ? k.username : '',
      ketua_full_name: k ? k.full_name : u.ketua_name,
      ketua_jabatan: k ? k.jabatan : `${u.ketua_title} ${u.short_label}`,
    };
  });
}

function parseRecipientUnits(rawUnits) {
  if (Array.isArray(rawUnits)) {
    return [...new Set(rawUnits.map((x) => String(x || '').trim().toUpperCase()).filter(Boolean))];
  }
  if (typeof rawUnits === 'string' && rawUnits.trim()) {
    try {
      const parsed = JSON.parse(rawUnits);
      if (Array.isArray(parsed)) {
        return [...new Set(parsed.map((x) => String(x || '').trim().toUpperCase()).filter(Boolean))];
      }
    } catch {
      return [...new Set(rawUnits.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean))];
    }
  }
  return [];
}

function syncOutgoingToInternalRecipients(db, outgoingId) {
  const sk = db.prepare('SELECT * FROM surat_keluar WHERE id = ?').get(outgoingId);
  if (!sk) return;

  const targetUnits = sk.recipient_type === 'internal' && APPROVED_STATUSES.has(sk.status)
    ? parseRecipientUnits(sk.recipient_units)
    : [];

  // Remove previously synced copies for units no longer targeted or if letter was unapproved
  const existingCopies = db.prepare('SELECT id, unit_code, status FROM surat_masuk WHERE source_outgoing_id = ?').all(sk.id);
  const targetSet = new Set(targetUnits);
  for (const copy of existingCopies) {
    if (!targetSet.has(copy.unit_code) && copy.status === 'Diterima') {
      db.prepare('DELETE FROM surat_masuk WHERE id = ?').run(copy.id);
    }
  }

  if (targetUnits.length === 0) return;

  const senderUnit = db.prepare('SELECT * FROM org_units WHERE unit_code = ?').get(sk.unit_code);
  const senderPrefix = senderUnit?.org_level === 'DEWAN PIMPINAN DAERAH' ? 'DPD SP PLN' : 'DPC SP PLN';
  const senderLabel = senderUnit ? `${senderPrefix} ${senderUnit.unit_name}` : sk.unit_code;
  const now = new Date().toISOString();
  const receivedDate = (sk.approved_at || sk.letter_date || now).slice(0, 10);
  const summaryText = `Surat digital internal terverifikasi dari ${senderLabel}`;

  for (const targetCode of targetUnits) {
    const unitExists = db.prepare('SELECT 1 FROM org_units WHERE unit_code = ?').get(targetCode);
    if (!unitExists) continue;

    const targetKetua = db.prepare(`
      SELECT id FROM users WHERE unit_code = ? AND role = 'pimpinan' AND is_active = 1 ORDER BY id ASC LIMIT 1
    `).get(targetCode);
    const targetUserId = targetKetua ? targetKetua.id : null;

    const existing = db.prepare('SELECT id FROM surat_masuk WHERE unit_code = ? AND source_outgoing_id = ?').get(targetCode, sk.id);
    if (existing) {
      db.prepare(`
        UPDATE surat_masuk
        SET letter_no = ?, letter_date = ?, sender = ?, subject = ?, category = ?, priority = ?,
            summary = ?, file_id = ?, source_unit_code = ?, target_user_id = ?, updated_at = ?
        WHERE id = ?
      `).run(
        sk.letter_no,
        sk.letter_date,
        senderLabel,
        sk.subject,
        sk.category,
        sk.priority,
        summaryText,
        sk.file_id,
        sk.unit_code,
        targetUserId,
        now,
        existing.id
      );
    } else {
      const agendaNo = getNextIncomingAgendaNo(db, receivedDate);
      db.prepare(`
        INSERT INTO surat_masuk (
          agenda_no, letter_no, letter_date, received_date, sender, subject,
          category, priority, status, summary, file_id, created_by,
          unit_code, source_outgoing_id, source_unit_code, target_user_id, is_read,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Diterima', ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(
        agendaNo,
        sk.letter_no,
        sk.letter_date,
        receivedDate,
        senderLabel,
        sk.subject,
        sk.category,
        sk.priority,
        summaryText,
        sk.file_id,
        sk.created_by,
        targetCode,
        sk.id,
        sk.unit_code,
        targetUserId,
        now,
        now
      );
    }
  }
}

module.exports = {
  APPROVED_STATUSES,
  canReceiveIncomingDirectly,
  getOrgForUnit,
  listOrgUnitsWithKetua,
  parseRecipientUnits,
  syncOutgoingToInternalRecipients,
};
