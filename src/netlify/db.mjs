import crypto from 'node:crypto';
import authMod from '../auth.js';
import letterNoMod from '../utils/letterNumber.js';
import orgUnitsMod from '../utils/orgUnits.js';

const { hashPassword } = authMod;
const { toRomanMonth, extractYear } = letterNoMod;
const { APPROVED_STATUSES, parseRecipientUnits } = orgUnitsMod;

export const DEFAULT_UNITS = [
  {
    unit_code: 'DPD-RKR',
    short_label: 'DPD UID RKR',
    org_level: 'DEWAN PIMPINAN DAERAH',
    org_name: 'SERIKAT PEKERJA PT PLN (PERSERO)',
    unit_name: 'UID RIAU DAN KEPRI',
    address: 'Kantor PT PLN (Persero) UID Riau dan Kepulauan Riau, Jl. Jenderal Sudirman No. 327, Pekanbaru',
    city: 'Pekanbaru',
    ketua_title: 'KETUA',
    ketua_name: 'Ketua DPD SP PLN UID RKR',
    sort_order: 1,
  },
  {
    unit_code: 'DPC-UP3PKU',
    short_label: 'DPC UP3 PEKANBARU',
    org_level: 'DEWAN PIMPINAN CABANG',
    org_name: 'SERIKAT PEKERJA PT PLN (PERSERO)',
    unit_name: 'UP3 PEKANBARU',
    address: 'Kantor PT PLN (Persero) Unit Pelaksana Pelayanan Pelanggan Pekanbaru Jalan Dr. Setia Budhi No.57, Kelurahan Rintis, Kecamatan Lima Puluh, Kota Pekanbaru, Riau (28155)',
    city: 'Pekanbaru',
    ketua_title: 'KETUA',
    ketua_name: 'AHMAD AJI PRAYITNO, S.H',
    sort_order: 2,
  },
  {
    unit_code: 'DPC-UP3BKN',
    short_label: 'DPC UP3 BANGKINANG',
    org_level: 'DEWAN PIMPINAN CABANG',
    org_name: 'SERIKAT PEKERJA PT PLN (PERSERO)',
    unit_name: 'UP3 BANGKINANG',
    address: 'Kantor PT PLN (Persero) UP3 Bangkinang, Kab. Kampar, Riau',
    city: 'Bangkinang',
    ketua_title: 'KETUA',
    ketua_name: 'Ketua DPC SP PLN UP3 Bangkinang',
    sort_order: 3,
  },
  {
    unit_code: 'DPC-UP3RGT',
    short_label: 'DPC UP3 RENGAT',
    org_level: 'DEWAN PIMPINAN CABANG',
    org_name: 'SERIKAT PEKERJA PT PLN (PERSERO)',
    unit_name: 'UP3 RENGAT',
    address: 'Kantor PT PLN (Persero) UP3 Rengat, Kab. Indragiri Hulu, Riau',
    city: 'Rengat',
    ketua_title: 'KETUA',
    ketua_name: 'Ketua DPC SP PLN UP3 Rengat',
    sort_order: 4,
  },
  {
    unit_code: 'DPC-UP3DUM',
    short_label: 'DPC UP3 DUMAI',
    org_level: 'DEWAN PIMPINAN CABANG',
    org_name: 'SERIKAT PEKERJA PT PLN (PERSERO)',
    unit_name: 'UP3 DUMAI',
    address: 'Kantor PT PLN (Persero) UP3 Dumai, Kota Dumai, Riau',
    city: 'Dumai',
    ketua_title: 'KETUA',
    ketua_name: 'Ketua DPC SP PLN UP3 Dumai',
    sort_order: 5,
  },
  {
    unit_code: 'DPC-UP2DRKR',
    short_label: 'DPC UP2D RIAU & KEPRI',
    org_level: 'DEWAN PIMPINAN CABANG',
    org_name: 'SERIKAT PEKERJA PT PLN (PERSERO)',
    unit_name: 'UP2D RIAU & KEPRI',
    address: 'Kantor PT PLN (Persero) UP2D Riau dan Kepulauan Riau, Pekanbaru, Riau',
    city: 'Pekanbaru',
    ketua_title: 'KETUA',
    ketua_name: 'Ketua DPC SP PLN UP2D Riau & Kepri',
    sort_order: 6,
  },
  {
    unit_code: 'DPC-UP3TPI',
    short_label: 'DPC UP3 TANJUNG PINANG',
    org_level: 'DEWAN PIMPINAN CABANG',
    org_name: 'SERIKAT PEKERJA PT PLN (PERSERO)',
    unit_name: 'UP3 TANJUNG PINANG',
    address: 'Kantor PT PLN (Persero) UP3 Tanjung Pinang, Kota Tanjungpinang, Kepulauan Riau',
    city: 'Tanjung Pinang',
    ketua_title: 'KETUA',
    ketua_name: 'Ketua DPC SP PLN UP3 Tanjung Pinang',
    sort_order: 7,
  },
];

const INITIAL_ACCOUNTS = [
  { username: 'superadmin', pass: 'SuperAdminSpPln2026!', full_name: 'Super Administrator AMS SP PLN', jabatan: 'Super Admin Organisasi', bidang: 'Kesekretariatan', role: 'super_admin', unit_code: 'DPD-RKR' },
  { username: 'admin', pass: 'AdminSpPln2026!', full_name: 'Sekretaris DPC UP3 Pekanbaru', jabatan: 'Sekretaris Cabang', bidang: 'Kesekretariatan', role: 'admin', unit_code: 'DPC-UP3PKU' },
  { username: 'ketua', pass: 'KetuaSpPln2026!', full_name: 'AHMAD AJI PRAYITNO, S.H', jabatan: 'KETUA DPC UP3 PEKANBARU', bidang: 'Pimpinan Cabang', role: 'pimpinan', unit_code: 'DPC-UP3PKU' },
  { username: 'pengurus', pass: 'PengurusSpPln2026!', full_name: 'Pengurus Bidang Advokasi', jabatan: 'Ketua Bidang Hubungan Industrial & Advokasi', bidang: 'Advokasi & Hukum', role: 'pengurus', unit_code: 'DPC-UP3PKU' },
  { username: 'sekretariat_pku', pass: 'SekretariatSpPln2026!', full_name: 'Sekretariat DPC SP PLN UP3 Pekanbaru', jabatan: 'Sekretariat DPC UP3 PEKANBARU', bidang: 'Kesekretariatan', role: 'pengurus', unit_code: 'DPC-UP3PKU' },

  { username: 'ketua_dpd', pass: 'KetuaSpPln2026!', full_name: 'Ketua DPD SP PLN UID RKR', jabatan: 'KETUA DPD UID RKR', bidang: 'Pimpinan Daerah', role: 'pimpinan', unit_code: 'DPD-RKR' },
  { username: 'sekretaris_dpd', pass: 'SekretarisSpPln2026!', full_name: 'Sekretaris DPD SP PLN UID RKR', jabatan: 'SEKRETARIS DPD UID RKR', bidang: 'Kesekretariatan', role: 'pengurus', unit_code: 'DPD-RKR' },
  { username: 'wakil_sekretaris_dpd', pass: 'SekretarisSpPln2026!', full_name: 'Wakil Sekretaris DPD SP PLN UID RKR', jabatan: 'WAKIL SEKRETARIS DPD UID RKR', bidang: 'Kesekretariatan', role: 'pengurus', unit_code: 'DPD-RKR' },
  { username: 'sekretariat_dpd', pass: 'SekretariatSpPln2026!', full_name: 'Sekretariat DPD SP PLN UID RKR', jabatan: 'Sekretariat DPD UID RKR', bidang: 'Kesekretariatan', role: 'pengurus', unit_code: 'DPD-RKR' },

  { username: 'ketua_bkn', pass: 'KetuaSpPln2026!', full_name: 'Ketua DPC SP PLN UP3 Bangkinang', jabatan: 'KETUA DPC UP3 BANGKINANG', bidang: 'Pimpinan Cabang', role: 'pimpinan', unit_code: 'DPC-UP3BKN' },
  { username: 'sekretariat_bkn', pass: 'SekretariatSpPln2026!', full_name: 'Sekretariat DPC SP PLN UP3 Bangkinang', jabatan: 'Sekretariat DPC UP3 BANGKINANG', bidang: 'Kesekretariatan', role: 'pengurus', unit_code: 'DPC-UP3BKN' },

  { username: 'ketua_rgt', pass: 'KetuaSpPln2026!', full_name: 'Ketua DPC SP PLN UP3 Rengat', jabatan: 'KETUA DPC UP3 RENGAT', bidang: 'Pimpinan Cabang', role: 'pimpinan', unit_code: 'DPC-UP3RGT' },
  { username: 'sekretariat_rgt', pass: 'SekretariatSpPln2026!', full_name: 'Sekretariat DPC SP PLN UP3 Rengat', jabatan: 'Sekretariat DPC UP3 RENGAT', bidang: 'Kesekretariatan', role: 'pengurus', unit_code: 'DPC-UP3RGT' },

  { username: 'ketua_dum', pass: 'KetuaSpPln2026!', full_name: 'Ketua DPC SP PLN UP3 Dumai', jabatan: 'KETUA DPC UP3 DUMAI', bidang: 'Pimpinan Cabang', role: 'pimpinan', unit_code: 'DPC-UP3DUM' },
  { username: 'sekretariat_dum', pass: 'SekretariatSpPln2026!', full_name: 'Sekretariat DPC SP PLN UP3 Dumai', jabatan: 'Sekretariat DPC UP3 DUMAI', bidang: 'Kesekretariatan', role: 'pengurus', unit_code: 'DPC-UP3DUM' },

  { username: 'ketua_up2d', pass: 'KetuaSpPln2026!', full_name: 'Ketua DPC SP PLN UP2D Riau & Kepri', jabatan: 'KETUA DPC UP2D RIAU & KEPRI', bidang: 'Pimpinan Cabang', role: 'pimpinan', unit_code: 'DPC-UP2DRKR' },
  { username: 'sekretariat_up2d', pass: 'SekretariatSpPln2026!', full_name: 'Sekretariat DPC SP PLN UP2D Riau & Kepri', jabatan: 'Sekretariat DPC UP2D RIAU & KEPRI', bidang: 'Kesekretariatan', role: 'pengurus', unit_code: 'DPC-UP2DRKR' },

  { username: 'ketua_tpi', pass: 'KetuaSpPln2026!', full_name: 'Ketua DPC SP PLN UP3 Tanjung Pinang', jabatan: 'KETUA DPC UP3 TANJUNG PINANG', bidang: 'Pimpinan Cabang', role: 'pimpinan', unit_code: 'DPC-UP3TPI' },
  { username: 'sekretariat_tpi', pass: 'SekretariatSpPln2026!', full_name: 'Sekretariat DPC SP PLN UP3 Tanjung Pinang', jabatan: 'Sekretariat DPC UP3 TANJUNG PINANG', bidang: 'Kesekretariatan', role: 'pengurus', unit_code: 'DPC-UP3TPI' },
];

const INITIAL_TEMPLATES = [
  {
    name: 'Surat Tugas',
    classification_code: 'TGS',
    category: 'Organisasi',
    default_subject: 'Surat Tugas',
    default_attachment: 'Ada',
    default_priority: 'Segera',
    default_recipient: '1. Bpk. [Nama Pegawai 1]\n2. Bpk. [Nama Pegawai 2]\n3. Bpk. [Nama Pegawai 3]',
    body_template: 'Sehubungan dengan Surat Undangan dari Manajemen PT PLN (Persero) UP3 Pekanbaru Nomor [Nomor Surat Undangan] tanggal [Tanggal Undangan] perihal [Perihal Undangan], dengan ini DPC SP PLN UP3 Pekanbaru menugaskan Saudara untuk menghadiri agenda tersebut yang akan dilaksanakan pada:\n\nHari / Tanggal : [Hari / Tanggal]\nWaktu : [13.30 WIB s/d Selesai]\nTempat : [Ruang Tengah Kantor UP3 Pekanbaru]\nAgenda : [Pelaksanaan LKS Bipartit / Agenda Kegiatan]\n\nDemikian disampaikan, atas perhatian dan kerja sama diucapkan terima kasih',
    default_tembusan: '',
  },
  {
    name: 'Undangan Rapat Pengurus / Konsolidasi',
    classification_code: 'UND',
    category: 'Organisasi',
    default_subject: 'Undangan Rapat Koordinasi Pengurus Serikat Pekerja PT PLN (Persero)',
    default_attachment: '1 (satu) berkas susunan acara',
    default_priority: 'Penting',
    default_recipient: 'Seluruh Pengurus DPC SP PLN UP3 Pekanbaru',
    body_template: 'Dengan hormat,\n\nSehubungan dengan agenda organisasi serta upaya penguatan peran Serikat Pekerja PT PLN (Persero) dalam memperjuangkan kesejahteraan anggota dan kelangsungan perusahaan, bersama ini kami mengundang Bapak/Ibu/Saudara untuk menghadiri rapat yang akan dilaksanakan pada:\n\nHari / Tanggal : [Isi Hari, Tanggal]\nWaktu : [Isi Jam] WIB - selesai\nTempat : [Isi Lokasi / Ruang Rapat / Link Daring]\nAgenda : [Isi Agenda Rapat]\n\nDemikian undangan ini kami sampaikan. Atas perhatian dan kehadirannya kami ucapkan terima kasih.',
    default_tembusan: '1. Arsip Kesekretariatan',
  },
  {
    name: 'Surat Edaran / Imbauan Anggota',
    classification_code: 'EDR',
    category: 'Umum',
    default_subject: 'Surat Edaran Pelaksanaan Konsolidasi dan Soliditas Anggota SP PLN',
    default_attachment: '-',
    default_priority: 'Biasa',
    default_recipient: 'Seluruh Anggota SP PLN UP3 Pekanbaru',
    body_template: "Assalamu'alaikum Wr. Wb. / Salam Sejahtera,\n\nDisampaikan kepada seluruh jajaran pengurus dan anggota Serikat Pekerja PT PLN (Persero) hal-hal sebagai berikut:\n\n1. Senantiasa menjaga soliditas, integritas, dan komunikasi organisasi;\n2. Setiap aspirasi terkait hak pekerja agar disampaikan secara berjenjang;\n3. Tetap mengutamakan keandalan pasokan listrik dan keselamatan kerja (K3).\n\nDemikian surat edaran ini disampaikan untuk dipedomani sebagaimana mestinya.",
    default_tembusan: '1. Arsip',
  },
];

export async function qAll(db, text, params = []) {
  const res = await db.pool.query(text, params);
  return res.rows;
}

export async function qOne(db, text, params = []) {
  const res = await db.pool.query(text, params);
  return res.rows[0] || null;
}

export async function qExec(db, text, params = []) {
  return db.pool.query(text, params);
}

let seedPromise = null;

export function ensureSeeded(db) {
  if (!seedPromise) {
    seedPromise = runSeed(db).catch((err) => {
      seedPromise = null;
      throw err;
    });
  }
  return seedPromise;
}

async function runSeed(db) {
  const now = new Date().toISOString();

  await qExec(
    db,
    `INSERT INTO org_settings (
      id, org_name, org_level, unit_name, unit_code, letter_no_format,
      address, phone, email, website, city,
      ketua_name, ketua_title, ketua_nip,
      sekretaris_name, sekretaris_title, sekretaris_nip,
      default_signer_mode, updated_at
    ) VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
    ON CONFLICT (id) DO NOTHING`,
    [
      'SERIKAT PEKERJA PT PLN (PERSERO)',
      'DEWAN PIMPINAN CABANG',
      'UP3 PEKANBARU',
      'DPC-UP3PKU',
      '{SEQ}/{UNIT}/SP-PLN/{ROMAN}/{YEAR}',
      'Kantor PT PLN (Persero) Unit Pelaksana Pelayanan Pelanggan Pekanbaru Jalan Dr. Setia Budhi No.57, Kelurahan Rintis, Kecamatan Lima Puluh, Kota Pekanbaru, Riau (28155)',
      '',
      '',
      '',
      'Pekanbaru',
      'AHMAD AJI PRAYITNO, S.H',
      'KETUA',
      '',
      'Sekretaris Cabang',
      'SEKRETARIS',
      '',
      'single',
      now,
    ]
  );

  for (const u of DEFAULT_UNITS) {
    await qExec(
      db,
      `INSERT INTO org_units (
        unit_code, short_label, org_level, org_name, unit_name,
        address, city, ketua_title, ketua_name, sort_order
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT (unit_code) DO NOTHING`,
      [u.unit_code, u.short_label, u.org_level, u.org_name, u.unit_name, u.address, u.city, u.ketua_title, u.ketua_name, u.sort_order]
    );
  }

  for (const acc of INITIAL_ACCOUNTS) {
    const existing = await qOne(db, 'SELECT id FROM users WHERE lower(username) = $1', [acc.username]);
    if (!existing) {
      await qExec(
        db,
        `INSERT INTO users (username, password_hash, full_name, nip, jabatan, bidang, role, unit_code, is_active, created_at, updated_at)
         VALUES ($1, $2, $3, '', $4, $5, $6, $7, 1, $8, $9)
         ON CONFLICT (username) DO NOTHING`,
        [acc.username, hashPassword(acc.pass), acc.full_name, acc.jabatan, acc.bidang, acc.role, acc.unit_code, now, now]
      );
    }
  }

  for (const t of INITIAL_TEMPLATES) {
    await qExec(
      db,
      `INSERT INTO surat_templates (
        name, classification_code, category, default_subject, default_attachment,
        default_priority, default_recipient, body_template, default_tembusan
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT (name) DO NOTHING`,
      [t.name, t.classification_code, t.category, t.default_subject, t.default_attachment, t.default_priority, t.default_recipient, t.body_template, t.default_tembusan]
    );
  }
}

export async function getOrgForUnitPg(db, unitCode) {
  const baseOrg = (await qOne(db, 'SELECT * FROM org_settings WHERE id = 1')) || {};
  const targetCode = String(unitCode || baseOrg.unit_code || 'DPC-UP3PKU').trim().toUpperCase();
  const unit = await qOne(db, 'SELECT * FROM org_units WHERE unit_code = $1', [targetCode]);
  if (!unit) return baseOrg;

  const ketuaUser = await qOne(
    db,
    `SELECT id, full_name, nip, jabatan
     FROM users
     WHERE unit_code = $1 AND role = 'pimpinan' AND is_active = 1
     ORDER BY id ASC LIMIT 1`,
    [targetCode]
  );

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

export async function listOrgUnitsWithKetuaPg(db) {
  const units = await qAll(db, 'SELECT * FROM org_units ORDER BY sort_order ASC, unit_code ASC');
  const ketuas = await qAll(
    db,
    `SELECT id, username, full_name, nip, jabatan, unit_code
     FROM users
     WHERE role = 'pimpinan' AND is_active = 1
     ORDER BY id ASC`
  );
  const ketuaByUnit = new Map();
  for (const k of ketuas) {
    if (!ketuaByUnit.has(k.unit_code)) ketuaByUnit.set(k.unit_code, k);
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

function pad2(n) { return String(n).padStart(2, '0'); }
function pad3(n) { return String(n).padStart(3, '0'); }
function pad4(n) { return String(n).padStart(4, '0'); }

function formatLetterNumber(pattern, { seqNumber, unitCode, classificationCode, roman, year }) {
  const tpl = pattern || '{SEQ}/{UNIT}/SP-PLN/{ROMAN}/{YEAR}';
  return tpl
    .replace(/\{SEQ3\}/g, pad3(seqNumber))
    .replace(/\{SEQ2\}/g, pad2(seqNumber))
    .replace(/\{SEQ\}/g, pad2(seqNumber))
    .replace(/\{UNIT\}/g, unitCode)
    .replace(/\{CLASS\}/g, classificationCode)
    .replace(/\{ROMAN\}/g, roman)
    .replace(/\{YEAR\}/g, String(year));
}

export async function getNextIncomingAgendaNoPg(db, receivedDate) {
  const year = extractYear(receivedDate);
  const prefix = `SM-${year}-`;
  const row = await qOne(db, 'SELECT agenda_no FROM surat_masuk WHERE agenda_no LIKE $1 ORDER BY id DESC LIMIT 1', [`${prefix}%`]);
  let nextNum = 1;
  if (row && row.agenda_no) {
    const tail = Number(row.agenda_no.slice(prefix.length));
    if (!Number.isNaN(tail)) nextNum = tail + 1;
  }
  while (await qOne(db, 'SELECT 1 FROM surat_masuk WHERE agenda_no = $1', [`${prefix}${pad4(nextNum)}`])) {
    nextNum += 1;
  }
  return `${prefix}${pad4(nextNum)}`;
}

export async function getNextOutgoingDetailsPg(db, letterDate, unitCode, classificationCode, pattern) {
  const year = extractYear(letterDate);
  const roman = toRomanMonth(letterDate);
  const cleanUnit = (unitCode || 'DPC-UP3PKU').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'DPC-UP3PKU';
  const cleanClass = (classificationCode || 'UMM').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'UMM';
  const org = await qOne(db, 'SELECT letter_no_format FROM org_settings WHERE id = 1');
  const activePattern = pattern || (org && org.letter_no_format) || '{SEQ}/{UNIT}/SP-PLN/{ROMAN}/{YEAR}';

  const maxRow = await qOne(
    db,
    'SELECT COALESCE(MAX(seq_number), 0)::int AS max_seq FROM surat_keluar WHERE year = $1 AND unit_code = $2',
    [year, cleanUnit]
  );
  let seqNumber = (maxRow?.max_seq || 0) + 1;
  let letterNo = formatLetterNumber(activePattern, { seqNumber, unitCode: cleanUnit, classificationCode: cleanClass, roman, year });

  while (await qOne(db, 'SELECT 1 FROM surat_keluar WHERE letter_no = $1', [letterNo])) {
    seqNumber += 1;
    letterNo = formatLetterNumber(activePattern, { seqNumber, unitCode: cleanUnit, classificationCode: cleanClass, roman, year });
  }

  const agendaPrefix = `SK-${year}-`;
  const lastAgenda = await qOne(db, 'SELECT agenda_no FROM surat_keluar WHERE agenda_no LIKE $1 ORDER BY id DESC LIMIT 1', [`${agendaPrefix}%`]);
  let agendaSeq = 1;
  if (lastAgenda && lastAgenda.agenda_no) {
    const tail = Number(lastAgenda.agenda_no.slice(agendaPrefix.length));
    if (!Number.isNaN(tail)) agendaSeq = tail + 1;
  }
  while (await qOne(db, 'SELECT 1 FROM surat_keluar WHERE agenda_no = $1', [`${agendaPrefix}${pad4(agendaSeq)}`])) {
    agendaSeq += 1;
  }

  return {
    seqNumber,
    year,
    unitCode: cleanUnit,
    classificationCode: cleanClass,
    agendaNo: `${agendaPrefix}${pad4(agendaSeq)}`,
    letterNo,
  };
}

export async function getNextNotulenNoPg(db, meetingDate) {
  const year = extractYear(meetingDate);
  const prefix = `NOT-${year}-`;
  const row = await qOne(db, 'SELECT notulen_no FROM notulen_rapat WHERE notulen_no LIKE $1 ORDER BY id DESC LIMIT 1', [`${prefix}%`]);
  let nextNum = 1;
  if (row && row.notulen_no) {
    const tail = Number(row.notulen_no.slice(prefix.length));
    if (!Number.isNaN(tail)) nextNum = tail + 1;
  }
  while (await qOne(db, 'SELECT 1 FROM notulen_rapat WHERE notulen_no = $1', [`${prefix}${pad4(nextNum)}`])) {
    nextNum += 1;
  }
  return `${prefix}${pad4(nextNum)}`;
}

export async function getNextArchiveNoPg(db, docDate) {
  const year = extractYear(docDate || new Date().toISOString().slice(0, 10));
  const prefix = `ARS-${year}-`;
  const row = await qOne(db, 'SELECT archive_no FROM arsip_dokumen WHERE archive_no LIKE $1 ORDER BY id DESC LIMIT 1', [`${prefix}%`]);
  let nextNum = 1;
  if (row && row.archive_no) {
    const tail = Number(row.archive_no.slice(prefix.length));
    if (!Number.isNaN(tail)) nextNum = tail + 1;
  }
  while (await qOne(db, 'SELECT 1 FROM arsip_dokumen WHERE archive_no = $1', [`${prefix}${pad4(nextNum)}`])) {
    nextNum += 1;
  }
  return `${prefix}${pad4(nextNum)}`;
}

export async function syncOutgoingToInternalRecipientsPg(db, outgoingId) {
  const sk = await qOne(db, 'SELECT * FROM surat_keluar WHERE id = $1', [outgoingId]);
  if (!sk) return;

  const targetUnits = sk.recipient_type === 'internal' && APPROVED_STATUSES.has(sk.status)
    ? parseRecipientUnits(sk.recipient_units)
    : [];

  const existingCopies = await qAll(db, 'SELECT id, unit_code, status FROM surat_masuk WHERE source_outgoing_id = $1', [sk.id]);
  const targetSet = new Set(targetUnits);
  for (const copy of existingCopies) {
    if (!targetSet.has(copy.unit_code) && copy.status === 'Diterima') {
      await qExec(db, 'DELETE FROM surat_masuk WHERE id = $1', [copy.id]);
    }
  }
  if (targetUnits.length === 0) return;

  const senderUnit = await qOne(db, 'SELECT * FROM org_units WHERE unit_code = $1', [sk.unit_code]);
  const senderPrefix = senderUnit?.org_level === 'DEWAN PIMPINAN DAERAH' ? 'DPD SP PLN' : 'DPC SP PLN';
  const senderLabel = senderUnit ? `${senderPrefix} ${senderUnit.unit_name}` : sk.unit_code;
  const now = new Date().toISOString();
  const receivedDate = (sk.approved_at || sk.letter_date || now).slice(0, 10);
  const summaryText = `Surat digital internal terverifikasi dari ${senderLabel}`;

  for (const targetCode of targetUnits) {
    const unitExists = await qOne(db, 'SELECT 1 FROM org_units WHERE unit_code = $1', [targetCode]);
    if (!unitExists) continue;

    const targetKetua = await qOne(
      db,
      `SELECT id FROM users WHERE unit_code = $1 AND role = 'pimpinan' AND is_active = 1 ORDER BY id ASC LIMIT 1`,
      [targetCode]
    );
    const targetUserId = targetKetua ? targetKetua.id : null;

    const existing = await qOne(db, 'SELECT id FROM surat_masuk WHERE unit_code = $1 AND source_outgoing_id = $2', [targetCode, sk.id]);
    if (existing) {
      await qExec(
        db,
        `UPDATE surat_masuk
         SET letter_no = $1, letter_date = $2, sender = $3, subject = $4, category = $5, priority = $6,
             summary = $7, file_id = $8, source_unit_code = $9, target_user_id = $10, updated_at = $11
         WHERE id = $12`,
        [sk.letter_no, sk.letter_date, senderLabel, sk.subject, sk.category, sk.priority, summaryText, sk.file_id, sk.unit_code, targetUserId, now, existing.id]
      );
    } else {
      const agendaNo = await getNextIncomingAgendaNoPg(db, receivedDate);
      await qExec(
        db,
        `INSERT INTO surat_masuk (
          agenda_no, letter_no, letter_date, received_date, sender, subject,
          category, priority, status, summary, file_id, created_by,
          unit_code, source_outgoing_id, source_unit_code, target_user_id, is_read,
          created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Diterima',$9,$10,$11,$12,$13,$14,$15,0,$16,$17)`,
        [agendaNo, sk.letter_no, sk.letter_date, receivedDate, senderLabel, sk.subject, sk.category, sk.priority, summaryText, sk.file_id, sk.created_by, targetCode, sk.id, sk.unit_code, targetUserId, now, now]
      );
    }
  }
}

export async function logAuditPg(db, user, action, entityType, entityId, detail) {
  try {
    await qExec(
      db,
      `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, detail, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [user ? user.id : null, user ? user.username : 'system', action, entityType, entityId ?? null, detail, new Date().toISOString()]
    );
  } catch {
    // non-fatal
  }
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function createSessionPg(db, userId, ttlMs = 24 * 60 * 60 * 1000) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
  await qExec(db, 'DELETE FROM sessions WHERE expires_at <= $1', [now.toISOString()]);
  await qExec(
    db,
    'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES ($1, $2, $3, $4)',
    [tokenHash, userId, expiresAt, now.toISOString()]
  );
  return { token, expiresAt };
}

export async function getSessionUserPg(db, token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const nowIso = new Date().toISOString();
  return qOne(
    db,
    `SELECT u.id, u.username, u.full_name, u.nip, u.jabatan, u.bidang, u.role, u.unit_code, u.is_active, s.expires_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > $2 AND u.is_active = 1`,
    [tokenHash, nowIso]
  );
}
