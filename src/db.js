'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth');

function ensureColumn(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function initDatabase(config) {
  fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  fs.mkdirSync(config.uploadsDir, { recursive: true });

  const db = new DatabaseSync(config.dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS org_units (
      unit_code TEXT PRIMARY KEY,
      short_label TEXT NOT NULL,
      org_level TEXT NOT NULL,
      org_name TEXT NOT NULL DEFAULT 'SERIKAT PEKERJA PT PLN (PERSERO)',
      unit_name TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT 'Pekanbaru',
      ketua_title TEXT NOT NULL DEFAULT 'KETUA',
      ketua_name TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      nip TEXT DEFAULT '',
      jabatan TEXT NOT NULL,
      bidang TEXT DEFAULT 'Kesekretariatan',
      role TEXT NOT NULL CHECK(role IN ('super_admin','admin','pimpinan','pengurus')),
      unit_code TEXT NOT NULL DEFAULT 'DPC-UP3PKU',
      is_active INTEGER NOT NULL DEFAULT 1,
      signature_file_id INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS org_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      org_name TEXT NOT NULL,
      org_level TEXT NOT NULL,
      unit_name TEXT NOT NULL DEFAULT 'UP3 PEKANBARU',
      unit_code TEXT NOT NULL,
      letter_no_format TEXT NOT NULL DEFAULT '{SEQ}/{UNIT}/SP-PLN/{ROMAN}/{YEAR}',
      address TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL,
      website TEXT NOT NULL,
      city TEXT NOT NULL,
      ketua_name TEXT NOT NULL,
      ketua_title TEXT NOT NULL,
      ketua_nip TEXT NOT NULL,
      sekretaris_name TEXT NOT NULL,
      sekretaris_title TEXT NOT NULL,
      sekretaris_nip TEXT NOT NULL,
      default_signer_mode TEXT NOT NULL DEFAULT 'single',
      stamp_file_id INTEGER,
      signature_file_id INTEGER,
      logo_right_file_id INTEGER,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS surat_masuk (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agenda_no TEXT NOT NULL UNIQUE,
      letter_no TEXT NOT NULL,
      letter_date TEXT NOT NULL,
      received_date TEXT NOT NULL,
      sender TEXT NOT NULL,
      subject TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Umum',
      priority TEXT NOT NULL DEFAULT 'Biasa' CHECK(priority IN ('Biasa','Penting','Segera','Rahasia')),
      status TEXT NOT NULL DEFAULT 'Diterima' CHECK(status IN ('Diterima','Didisposisikan','Diproses','Selesai','Diarsipkan')),
      summary TEXT DEFAULT '',
      file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS disposisi (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incoming_id INTEGER NOT NULL REFERENCES surat_masuk(id) ON DELETE CASCADE,
      from_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      to_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      target_bidang TEXT NOT NULL,
      instruction TEXT NOT NULL,
      due_date TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Belum Diproses' CHECK(status IN ('Belum Diproses','Sedang Diproses','Selesai')),
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS surat_keluar (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agenda_no TEXT NOT NULL UNIQUE,
      letter_no TEXT NOT NULL UNIQUE,
      seq_number INTEGER NOT NULL,
      year INTEGER NOT NULL,
      unit_code TEXT NOT NULL,
      classification_code TEXT NOT NULL,
      letter_date TEXT NOT NULL,
      recipient TEXT NOT NULL,
      recipient_address TEXT DEFAULT '',
      subject TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Umum',
      priority TEXT NOT NULL DEFAULT 'Biasa' CHECK(priority IN ('Biasa','Penting','Segera','Rahasia')),
      attachment_text TEXT DEFAULT '-',
      body TEXT NOT NULL,
      tembusan TEXT DEFAULT '',
      signer_mode TEXT NOT NULL DEFAULT 'single',
      signer_left_title TEXT DEFAULT '',
      signer_left_name TEXT DEFAULT '',
      signer_left_nip TEXT DEFAULT '',
      signer_right_title TEXT DEFAULT '',
      signer_right_name TEXT DEFAULT '',
      signer_right_nip TEXT DEFAULT '',
      ttd_mode TEXT NOT NULL DEFAULT 'manual',
      cap_mode TEXT NOT NULL DEFAULT 'manual',
      digital_sign_token TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Draft' CHECK(status IN ('Draft','Menunggu Persetujuan','Disetujui','Terkirim','Diarsipkan')),
      file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      approved_at TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS surat_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      classification_code TEXT NOT NULL,
      category TEXT NOT NULL,
      default_subject TEXT NOT NULL,
      default_attachment TEXT NOT NULL DEFAULT '-',
      default_priority TEXT NOT NULL DEFAULT 'Biasa',
      default_recipient TEXT NOT NULL DEFAULT '',
      body_template TEXT NOT NULL,
      default_tembusan TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      username TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id INTEGER,
      detail TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notulen_rapat (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      notulen_no TEXT NOT NULL UNIQUE,
      meeting_title TEXT NOT NULL,
      meeting_date TEXT NOT NULL,
      meeting_time TEXT NOT NULL,
      meeting_place TEXT NOT NULL,
      attendees TEXT NOT NULL,
      note_taker TEXT NOT NULL,
      agenda TEXT NOT NULL,
      presenter TEXT NOT NULL,
      discussion TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Draft' CHECK(status IN ('Draft','Menunggu Persetujuan','Disetujui','Diarsipkan')),
      ttd_mode TEXT NOT NULL DEFAULT 'manual',
      cap_mode TEXT NOT NULL DEFAULT 'manual',
      digital_sign_token TEXT DEFAULT '',
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      approved_at TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notulen_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      notulen_id INTEGER NOT NULL REFERENCES notulen_rapat(id) ON DELETE CASCADE,
      file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      caption TEXT DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS arsip_dokumen (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      archive_no TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      doc_number TEXT DEFAULT '',
      doc_date TEXT DEFAULT '',
      issuer TEXT DEFAULT '',
      scope TEXT NOT NULL DEFAULT 'semua_unit' CHECK(scope IN ('semua_unit','unit_sendiri')),
      unit_code TEXT NOT NULL DEFAULT 'DPD-RKR',
      description TEXT DEFAULT '',
      file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_surat_masuk_received ON surat_masuk(received_date DESC);
    CREATE INDEX IF NOT EXISTS idx_surat_keluar_date ON surat_keluar(letter_date DESC);
    CREATE INDEX IF NOT EXISTS idx_disposisi_incoming ON disposisi(incoming_id);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notulen_date ON notulen_rapat(meeting_date DESC);
    CREATE INDEX IF NOT EXISTS idx_arsip_cat_date ON arsip_dokumen(doc_date DESC, id DESC);
  `);

  runMigrations(db);
  seedInitialData(db);
  seedUnitsAndUsers(db);
  return db;
}

const DEFAULT_UNITS = [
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

const UNIT_ACCOUNTS = [
  { username: 'superadmin', pass: 'SuperAdminSpPln2026!', full_name: 'Super Administrator AMS SP PLN', jabatan: 'Super Admin Organisasi', bidang: 'Kesekretariatan', role: 'super_admin', unit_code: 'DPD-RKR' },

  { username: 'ketua_dpd', pass: 'KetuaSpPln2026!', full_name: 'Ketua DPD SP PLN UID RKR', jabatan: 'KETUA DPD UID RKR', bidang: 'Pimpinan Daerah', role: 'pimpinan', unit_code: 'DPD-RKR' },
  { username: 'sekretaris_dpd', pass: 'SekretarisSpPln2026!', full_name: 'Sekretaris DPD SP PLN UID RKR', jabatan: 'SEKRETARIS DPD UID RKR', bidang: 'Kesekretariatan', role: 'pengurus', unit_code: 'DPD-RKR' },
  { username: 'wakil_sekretaris_dpd', pass: 'SekretarisSpPln2026!', full_name: 'Wakil Sekretaris DPD SP PLN UID RKR', jabatan: 'WAKIL SEKRETARIS DPD UID RKR', bidang: 'Kesekretariatan', role: 'pengurus', unit_code: 'DPD-RKR' },
  { username: 'sekretariat_dpd', pass: 'SekretariatSpPln2026!', full_name: 'Sekretariat DPD SP PLN UID RKR', jabatan: 'Sekretariat DPD UID RKR', bidang: 'Kesekretariatan', role: 'pengurus', unit_code: 'DPD-RKR' },

  { username: 'sekretariat_pku', pass: 'SekretariatSpPln2026!', full_name: 'Sekretariat DPC SP PLN UP3 Pekanbaru', jabatan: 'Sekretariat DPC UP3 PEKANBARU', bidang: 'Kesekretariatan', role: 'pengurus', unit_code: 'DPC-UP3PKU' },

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

function seedUnitsAndUsers(db) {
  const now = new Date().toISOString();
  const upsertUnit = db.prepare(`
    INSERT OR IGNORE INTO org_units (
      unit_code, short_label, org_level, org_name, unit_name,
      address, city, ketua_title, ketua_name, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const u of DEFAULT_UNITS) {
    upsertUnit.run(
      u.unit_code,
      u.short_label,
      u.org_level,
      u.org_name,
      u.unit_name,
      u.address,
      u.city,
      u.ketua_title,
      u.ketua_name,
      u.sort_order
    );
  }

  // Ensure existing DPC-UP3PKU org_settings changes stay synced with org_units
  const mainOrg = db.prepare('SELECT * FROM org_settings WHERE id = 1').get();
  if (mainOrg && mainOrg.unit_code) {
    db.prepare(`
      UPDATE org_units
      SET org_level = ?, org_name = ?, unit_name = ?, address = ?, city = ?, ketua_title = ?, ketua_name = ?
      WHERE unit_code = ?
    `).run(
      mainOrg.org_level,
      mainOrg.org_name,
      mainOrg.unit_name,
      mainOrg.address,
      mainOrg.city,
      mainOrg.ketua_title,
      mainOrg.ketua_name,
      mainOrg.unit_code
    );
  }

  // Ensure legacy accounts belong to DPC-UP3PKU
  db.prepare("UPDATE users SET unit_code = 'DPC-UP3PKU' WHERE unit_code IS NULL OR unit_code = ''").run();

  const checkUser = db.prepare('SELECT id FROM users WHERE lower(username) = ?');
  const insertUser = db.prepare(`
    INSERT INTO users (username, password_hash, full_name, nip, jabatan, bidang, role, unit_code, is_active, created_at, updated_at)
    VALUES (?, ?, ?, '', ?, ?, ?, ?, 1, ?, ?)
  `);
  for (const acc of UNIT_ACCOUNTS) {
    if (!checkUser.get(acc.username)) {
      insertUser.run(
        acc.username,
        hashPassword(acc.pass),
        acc.full_name,
        acc.jabatan,
        acc.bidang,
        acc.role,
        acc.unit_code,
        now,
        now
      );
    }
  }
}

function migrateUsersRoleConstraint(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  if (!row || !row.sql || row.sql.includes("'super_admin'")) return;

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN;');
  try {
    db.exec(`
      CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        nip TEXT DEFAULT '',
        jabatan TEXT NOT NULL,
        bidang TEXT DEFAULT 'Kesekretariatan',
        role TEXT NOT NULL CHECK(role IN ('super_admin','admin','pimpinan','pengurus')),
        unit_code TEXT NOT NULL DEFAULT 'DPC-UP3PKU',
        is_active INTEGER NOT NULL DEFAULT 1,
        signature_file_id INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO users_new (id, username, password_hash, full_name, nip, jabatan, bidang, role, unit_code, is_active, signature_file_id, created_at, updated_at)
      SELECT id, username, password_hash, full_name, nip, jabatan, bidang, role, COALESCE(NULLIF(unit_code, ''), 'DPC-UP3PKU'), is_active, signature_file_id, created_at, updated_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
    `);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function runMigrations(db) {
  ensureColumn(db, 'users', 'signature_file_id', 'INTEGER');
  ensureColumn(db, 'users', 'unit_code', "TEXT NOT NULL DEFAULT 'DPC-UP3PKU'");
  migrateUsersRoleConstraint(db);
  ensureColumn(db, 'org_settings', 'unit_name', "TEXT NOT NULL DEFAULT 'UP3 PEKANBARU'");
  ensureColumn(db, 'org_settings', 'letter_no_format', "TEXT NOT NULL DEFAULT '{SEQ}/{UNIT}/SP-PLN/{ROMAN}/{YEAR}'");
  ensureColumn(db, 'org_settings', 'default_signer_mode', "TEXT NOT NULL DEFAULT 'single'");
  ensureColumn(db, 'org_settings', 'stamp_file_id', 'INTEGER');
  ensureColumn(db, 'org_settings', 'signature_file_id', 'INTEGER');
  ensureColumn(db, 'org_settings', 'logo_right_file_id', 'INTEGER');

  ensureColumn(db, 'surat_masuk', 'unit_code', "TEXT NOT NULL DEFAULT 'DPC-UP3PKU'");
  ensureColumn(db, 'surat_masuk', 'source_outgoing_id', 'INTEGER');
  ensureColumn(db, 'surat_masuk', 'source_unit_code', "TEXT DEFAULT ''");
  ensureColumn(db, 'surat_masuk', 'target_user_id', 'INTEGER');
  ensureColumn(db, 'surat_masuk', 'is_read', 'INTEGER NOT NULL DEFAULT 1');

  ensureColumn(db, 'surat_keluar', 'signer_mode', "TEXT NOT NULL DEFAULT 'single'");
  ensureColumn(db, 'surat_keluar', 'ttd_mode', "TEXT NOT NULL DEFAULT 'manual'");
  ensureColumn(db, 'surat_keluar', 'cap_mode', "TEXT NOT NULL DEFAULT 'manual'");
  ensureColumn(db, 'surat_keluar', 'digital_sign_token', "TEXT DEFAULT ''");
  ensureColumn(db, 'surat_keluar', 'recipient_type', "TEXT NOT NULL DEFAULT 'eksternal'");
  ensureColumn(db, 'surat_keluar', 'recipient_units', "TEXT NOT NULL DEFAULT '[]'");

  ensureColumn(db, 'notulen_rapat', 'unit_code', "TEXT NOT NULL DEFAULT 'DPC-UP3PKU'");

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_surat_masuk_sync
      ON surat_masuk(unit_code, source_outgoing_id)
      WHERE source_outgoing_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_surat_masuk_unit ON surat_masuk(unit_code, received_date DESC);
    CREATE INDEX IF NOT EXISTS idx_surat_keluar_unit ON surat_keluar(unit_code, letter_date DESC);
  `);

  ensureColumn(db, 'surat_templates', 'default_priority', "TEXT NOT NULL DEFAULT 'Biasa'");
  ensureColumn(db, 'surat_templates', 'default_recipient', "TEXT NOT NULL DEFAULT ''");

  // Sync template updates requested by user on existing databases
  db.prepare("DELETE FROM surat_templates WHERE name = ?")
    .run('Usulan / Penyampaian Aspirasi Pegawai (LKS Bipartit)');

  const suratTugasBody = `Sehubungan dengan Surat Undangan dari Manajemen PT PLN (Persero) UP3 Pekanbaru Nomor [Nomor Surat Undangan] tanggal [Tanggal Undangan] perihal [Perihal Undangan], dengan ini DPC SP PLN UP3 Pekanbaru menugaskan Saudara untuk menghadiri agenda tersebut yang akan dilaksanakan pada:\n\nHari / Tanggal : [Hari / Tanggal]\nWaktu : [13.30 WIB s/d Selesai]\nTempat : [Ruang Tengah Kantor UP3 Pekanbaru]\nAgenda : [Pelaksanaan LKS Bipartit / Agenda Kegiatan]\n\nDemikian disampaikan, atas perhatian dan kerja sama diucapkan terima kasih`;
  const suratTugasRecipient = `1. Bpk. [Nama Pegawai 1]\n2. Bpk. [Nama Pegawai 2]\n3. Bpk. [Nama Pegawai 3]`;

  const oldTugas = db.prepare("SELECT id FROM surat_templates WHERE name = 'Surat Tugas Pengurus / Delegasi'").get();
  if (oldTugas) {
    db.prepare(`
      UPDATE surat_templates
      SET name = ?, classification_code = ?, category = ?, default_subject = ?, default_attachment = ?,
          default_priority = ?, default_recipient = ?, body_template = ?, default_tembusan = ?
      WHERE id = ?
    `).run(
      'Surat Tugas',
      'TGS',
      'Organisasi',
      'Surat Tugas',
      'Ada',
      'Segera',
      suratTugasRecipient,
      suratTugasBody,
      '',
      oldTugas.id
    );
  }
}

function seedInitialData(db) {
  const now = new Date().toISOString();

  const orgCount = db.prepare('SELECT COUNT(*) AS cnt FROM org_settings').get().cnt;
  if (orgCount === 0) {
    db.prepare(`
      INSERT INTO org_settings (
        id, org_name, org_level, unit_name, unit_code, letter_no_format,
        address, phone, email, website, city,
        ketua_name, ketua_title, ketua_nip,
        sekretaris_name, sekretaris_title, sekretaris_nip,
        default_signer_mode, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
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
      now
    );
  }

  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (userCount === 0) {
    const insertUser = db.prepare(`
      INSERT INTO users (username, password_hash, full_name, nip, jabatan, bidang, role, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);

    insertUser.run(
      'admin',
      hashPassword('AdminSpPln2026!'),
      'Sekretaris DPC UP3 Pekanbaru',
      '',
      'Sekretaris Cabang',
      'Kesekretariatan',
      'admin',
      now,
      now
    );

    insertUser.run(
      'ketua',
      hashPassword('KetuaSpPln2026!'),
      'AHMAD AJI PRAYITNO, S.H',
      '',
      'KETUA DPC UP3 PEKANBARU',
      'Pimpinan Cabang',
      'pimpinan',
      now,
      now
    );

    insertUser.run(
      'pengurus',
      hashPassword('PengurusSpPln2026!'),
      'Pengurus Bidang Advokasi',
      '',
      'Ketua Bidang Hubungan Industrial & Advokasi',
      'Advokasi & Hukum',
      'pengurus',
      now,
      now
    );
  }

  const tplCount = db.prepare('SELECT COUNT(*) AS cnt FROM surat_templates').get().cnt;
  if (tplCount === 0) {
    const insertTpl = db.prepare(`
      INSERT INTO surat_templates (
        name, classification_code, category, default_subject, default_attachment,
        default_priority, default_recipient, body_template, default_tembusan
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertTpl.run(
      'Surat Tugas',
      'TGS',
      'Organisasi',
      'Surat Tugas',
      'Ada',
      'Segera',
      `1. Bpk. [Nama Pegawai 1]\n2. Bpk. [Nama Pegawai 2]\n3. Bpk. [Nama Pegawai 3]`,
      `Sehubungan dengan Surat Undangan dari Manajemen PT PLN (Persero) UP3 Pekanbaru Nomor [Nomor Surat Undangan] tanggal [Tanggal Undangan] perihal [Perihal Undangan], dengan ini DPC SP PLN UP3 Pekanbaru menugaskan Saudara untuk menghadiri agenda tersebut yang akan dilaksanakan pada:\n\nHari / Tanggal : [Hari / Tanggal]\nWaktu : [13.30 WIB s/d Selesai]\nTempat : [Ruang Tengah Kantor UP3 Pekanbaru]\nAgenda : [Pelaksanaan LKS Bipartit / Agenda Kegiatan]\n\nDemikian disampaikan, atas perhatian dan kerja sama diucapkan terima kasih`,
      ''
    );

    insertTpl.run(
      'Undangan Rapat Pengurus / Konsolidasi',
      'UND',
      'Organisasi',
      'Undangan Rapat Koordinasi Pengurus Serikat Pekerja PT PLN (Persero)',
      '1 (satu) berkas susunan acara',
      'Penting',
      'Seluruh Pengurus DPC SP PLN UP3 Pekanbaru',
      `Dengan hormat,\n\nSehubungan dengan agenda organisasi serta upaya penguatan peran Serikat Pekerja PT PLN (Persero) dalam memperjuangkan kesejahteraan anggota dan kelangsungan perusahaan, bersama ini kami mengundang Bapak/Ibu/Saudara untuk menghadiri rapat yang akan dilaksanakan pada:\n\nHari / Tanggal : [Isi Hari, Tanggal]\nWaktu : [Isi Jam] WIB - selesai\nTempat : [Isi Lokasi / Ruang Rapat / Link Daring]\nAgenda : [Isi Agenda Rapat]\n\nDemikian undangan ini kami sampaikan. Atas perhatian dan kehadirannya kami ucapkan terima kasih.`,
      '1. Arsip Kesekretariatan'
    );

    insertTpl.run(
      'Surat Edaran / Imbauan Anggota',
      'EDR',
      'Umum',
      'Surat Edaran Pelaksanaan Konsolidasi dan Soliditas Anggota SP PLN',
      '-',
      'Biasa',
      'Seluruh Anggota SP PLN UP3 Pekanbaru',
      `Assalamu'alaikum Wr. Wb. / Salam Sejahtera,\n\nDisampaikan kepada seluruh jajaran pengurus dan anggota Serikat Pekerja PT PLN (Persero) hal-hal sebagai berikut:\n\n1. Senantiasa menjaga soliditas, integritas, dan komunikasi organisasi;\n2. Setiap aspirasi terkait hak pekerja agar disampaikan secara berjenjang;\n3. Tetap mengutamakan keandalan pasokan listrik dan keselamatan kerja (K3).\n\nDemikian surat edaran ini disampaikan untuk dipedomani sebagaimana mestinya.`,
      '1. Arsip'
    );
  }

  const smCount = db.prepare('SELECT COUNT(*) AS cnt FROM surat_masuk').get().cnt;
  const skCount = db.prepare('SELECT COUNT(*) AS cnt FROM surat_keluar').get().cnt;

  if (smCount === 0) {
    db.prepare(`
      INSERT INTO surat_masuk (
        agenda_no, letter_no, letter_date, received_date, sender, subject,
        category, priority, status, summary, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      'SM-2026-0001',
      '0412/HC.01.02/UID-RKR/2026',
      '2026-12-15',
      '2026-12-16',
      'Manajemen PT PLN (Persero) UID Riau dan Kepulauan Riau',
      'Tindak Lanjut Forum LKS Bipartit Periode Semester II Tahun 2026',
      'Hubungan Industrial',
      'Penting',
      'Didisposisikan',
      'Pembahasan aspirasi mutasi dan rotasi pegawai generalis serta evaluasi program K3 unit.',
      now,
      now
    );

    db.prepare(`
      INSERT INTO disposisi (incoming_id, from_user_id, to_user_id, target_bidang, instruction, due_date, status, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      1,
      2,
      3,
      'Advokasi & Hukum',
      'Mohon inventarisir pegawai generalis masa jabatan > 3 tahun untuk bahan surat usulan ke DPD UID RKR.',
      '2026-12-31',
      'Sedang Diproses',
      'Daftar usulan sudah dihimpun.',
      now,
      now
    );
  }

  if (skCount === 0) {
    db.prepare(`
      INSERT INTO surat_keluar (
        agenda_no, letter_no, seq_number, year, unit_code, classification_code,
        letter_date, recipient, recipient_address, subject, category, priority,
        attachment_text, body, tembusan,
        signer_mode, signer_left_title, signer_left_name, signer_left_nip,
        signer_right_title, signer_right_name, signer_right_nip,
        ttd_mode, cap_mode, digital_sign_token,
        status, created_by, approved_by, approved_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'SK-2026-0001',
      '15/DPC-UP3PKU/SP-PLN/XII/2026',
      15,
      2026,
      'DPC-UP3PKU',
      'AUD',
      '2026-12-17',
      'Ketua SP DPD UID RKR',
      'Tempat',
      'Usulan Pembahasan Mutasi (Promosi/Rotasi) bagi Pegawai Generalis tertentu dengan Masa Jabatan > 3 Tahun',
      'Hubungan Industrial',
      'Segera',
      'Ada',
      `Menindaklanjuti aspirasi pegawai yang telah dibahas dalam forum Lembaga Kerja Sama (LKS) Bipartit periode Juli 2026 terkait masih terdapatnya sejumlah pegawai generalis tertentu di lingkungan UP3 Pekanbaru yang menduduki jabatan yang sama selama lebih dari 3 (tiga) tahun, kami sampaikan hal-hal sebagai berikut:\n\n1. Manajemen bersama DPC Serikat Pekerja UP3 Pekanbaru telah melaksanakan pertemuan dengan pegawai generalis terkait yang memiliki masa jabatan lebih dari 3 (tiga) tahun. Pertemuan tersebut bertujuan untuk menggali aspirasi secara langsung, memberikan motivasi, serta menjaga semangat kerja pegawai dalam menjalankan tugas operasional Perusahaan.\n2. Dalam pertemuan tersebut, disepakati perlunya langkah tindak lanjut berupa penyampaian aspirasi secara resmi kepada HCBP (Human Capital Business Partner) dan Manajemen UID Riau dan Kepulauan Riau agar pegawai yang bersangkutan memperoleh kesempatan pengembangan karier melalui mekanisme mutasi, baik berupa promosi maupun rotasi.\n\nSehubungan dengan hal tersebut, kami memohon dukungan dan fasilitasi DPD Serikat Pekerja PT PLN (Persero) UID Riau dan Kepulauan Riau untuk menyampaikan serta membahas usulan ini bersama Manajemen UID Riau dan Kepri dan HCBP Area 2. Diharapkan aspirasi pegawai generalis tertentu yang telah menjabat lebih dari 3 (tiga) tahun dapat segera direalisasikan sebagai bentuk pengembangan kompetensi, penyegaran organisasi, serta optimalisasi pengelolaan Sumber Daya Manusia (SDM).\n\nDemikian disampaikan, atas perhatian dan kerja sama diucapkan terima kasih`,
      '',
      'single',
      '',
      '',
      '',
      'KETUA',
      'AHMAD AJI PRAYITNO, S.H',
      '',
      'digital',
      'digital',
      'SPPLN-VER-2026-0001',
      'Disetujui',
      1,
      2,
      now,
      now,
      now
    );
  }

  const notulenCount = db.prepare('SELECT COUNT(*) AS cnt FROM notulen_rapat').get().cnt;
  if (notulenCount === 0) {
    db.prepare(`
      INSERT INTO notulen_rapat (
        notulen_no, meeting_title, meeting_date, meeting_time, meeting_place,
        attendees, note_taker, agenda, presenter, discussion,
        status, ttd_mode, cap_mode, digital_sign_token,
        created_by, approved_by, approved_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'NOT-2026-0001',
      'RAPAT KERJA',
      '2026-04-24',
      '09.00 WIB – selesai',
      'Kantor UID Ruangan BINTAN',
      `Ketua DPD SP PLN UID Riau dan Kepri\nSekretaris DPD SP PLN UID Riau dan Kepri\nBendahara DPD SP PLN UID Riau dan Kepri\nSeluruh Pengurus DPD SP PLN UID Riau dan Kepri`,
      'Biro Kesekretariatan',
      'Rapat Kerja Daerah SP PLN UID Riau dan Kepri',
      'Sekretaris dan Wakil Sekretaris',
      `1. Mekanisme pendistribusian iuran ke Dewan Pimpinan Pusat, Dewan Pimpinan Daerah dan Dewan Pimpinan Cabang memakai Peraturan Organisasi Nomor DPP-001/ADM-PO/SP PLN/X/2025 tentang Uiran Anggota. Pasal 5 Pendistribusian iuran berbunyi "Pendistribusian iuran anggota dilakukan dengan ketentuan :\n   a. DPD yang tidak memiliki DPC menerima 50% dari DPP sesuai perolehan unit;\n   b. DPD yang memiliki DPC menerima 60% dari DPP sesuai perolehan unit;\n   c. Seluruh DPD meneruskan 45% kepada DPC sesuai perolehan unit;\n   d. DPC yang memiliki DPAC dapat mendistribusikan sesuai kesepakatan kebutuhan DPAC;\n   e. DPD anak dan Cucu Perusahaan yang tidak memiliki DPC menyetor 50% kepada DPP sesuai perolehan unit;\n   f. DPD anak dan Cucu Perusahaan yang memiliki DPC menyetorkan 40% kepada DPP sesuai perolehan unit;\n   Artinya porsi distribusi IURAN ANGGOTA untuk DPP 40%, DPD 15%, DPC 45%.\n2. Penghimpunan dana perjuangan di tingkat Dewan Pimpinan Cabang (DPC) disetorkan melalui Dewan Pimpinan Daerah (DPD) untuk memudahkan Dewan Pimpinan Pusat (DPP) dalam merekapitulasi data secara nasional\n3. Menyusun Uraian Tugas dan Fungsi (Job Description) Pengurus DPD SP PLN UID Riau dan Kepri guna memberikan kejelasan mengenai tanggung jawab serta arah kerja bagi setiap pengurus, data terlampir.\n4. Mempersiapkan administrasi berupa Surat Tugas guna mendukung kelancaran agenda terdekat, yaitu pelantikan Pengurus Dewan Pimpinan Daerah SP PLN UID Riau dan Kepri periode 2026-20230.\n5. Bersamaan dengan agenda pelantikan pengurus DPD, akan diluncurkan Sistem Pengelolaan Management Surat (digital). Inovasi ini merupakan langkah transformasi menuju organisasi modern yang memastikan seluruh dokumen tertata dan terarsip dengan baik secara komputerisasi, sehingga memudahkan proses pembuatan, penyimpanan, pencarian, hingga monitoring surat-menyurat secara real-time.\n6. Melaksanakan program edukasi disiplin pegawai secara rutin setiap hari Rabu guna meminimalisasi potensi pelanggaran dan pengenaan sanksi. Program ini direalisasikan dalam bentuk flyer digital melalui kolaborasi antara Bidang Advokasi dan Bidang Kesekretariatan DPD, serta memastikan distribusinya menjangkau seluruh anggota secara menyeluruh`,
      'Disetujui',
      'manual',
      'manual',
      'SPPLN-NOT-2026-0001',
      1,
      2,
      now,
      now,
      now
    );
  }
}

module.exports = { initDatabase };
