-- AMS SP PLN initial PostgreSQL schema for Netlify Database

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
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  nip TEXT DEFAULT '',
  jabatan TEXT NOT NULL,
  bidang TEXT DEFAULT 'Kesekretariatan',
  role TEXT NOT NULL CHECK (role IN ('super_admin','admin','pimpinan','pengurus')),
  unit_code TEXT NOT NULL DEFAULT 'DPC-UP3PKU',
  is_active INTEGER NOT NULL DEFAULT 1,
  signature_file_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id SERIAL PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS org_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  org_name TEXT NOT NULL,
  org_level TEXT NOT NULL,
  unit_name TEXT NOT NULL DEFAULT 'UP3 PEKANBARU',
  unit_code TEXT NOT NULL,
  letter_no_format TEXT NOT NULL DEFAULT '{SEQ}/{UNIT}/SP-PLN/{ROMAN}/{YEAR}',
  address TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT 'Pekanbaru',
  ketua_name TEXT NOT NULL,
  ketua_title TEXT NOT NULL,
  ketua_nip TEXT NOT NULL DEFAULT '',
  sekretaris_name TEXT NOT NULL,
  sekretaris_title TEXT NOT NULL,
  sekretaris_nip TEXT NOT NULL DEFAULT '',
  default_signer_mode TEXT NOT NULL DEFAULT 'single',
  stamp_file_id INTEGER,
  signature_file_id INTEGER,
  logo_right_file_id INTEGER,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
  id SERIAL PRIMARY KEY,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS surat_masuk (
  id SERIAL PRIMARY KEY,
  agenda_no TEXT NOT NULL UNIQUE,
  letter_no TEXT NOT NULL,
  letter_date TEXT NOT NULL,
  received_date TEXT NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Umum',
  priority TEXT NOT NULL DEFAULT 'Biasa' CHECK (priority IN ('Biasa','Penting','Segera','Rahasia')),
  status TEXT NOT NULL DEFAULT 'Diterima' CHECK (status IN ('Diterima','Didisposisikan','Diproses','Selesai','Diarsipkan')),
  summary TEXT DEFAULT '',
  file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  unit_code TEXT NOT NULL DEFAULT 'DPC-UP3PKU',
  source_outgoing_id INTEGER,
  source_unit_code TEXT DEFAULT '',
  target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  is_read INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS disposisi (
  id SERIAL PRIMARY KEY,
  incoming_id INTEGER NOT NULL REFERENCES surat_masuk(id) ON DELETE CASCADE,
  from_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  to_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  target_bidang TEXT NOT NULL,
  instruction TEXT NOT NULL,
  due_date TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Belum Diproses' CHECK (status IN ('Belum Diproses','Sedang Diproses','Selesai')),
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS surat_keluar (
  id SERIAL PRIMARY KEY,
  agenda_no TEXT NOT NULL UNIQUE,
  letter_no TEXT NOT NULL UNIQUE,
  seq_number INTEGER NOT NULL,
  year INTEGER NOT NULL,
  unit_code TEXT NOT NULL,
  classification_code TEXT NOT NULL,
  letter_date TEXT NOT NULL,
  recipient TEXT NOT NULL,
  recipient_address TEXT DEFAULT '',
  recipient_type TEXT NOT NULL DEFAULT 'eksternal',
  recipient_units TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Umum',
  priority TEXT NOT NULL DEFAULT 'Biasa' CHECK (priority IN ('Biasa','Penting','Segera','Rahasia')),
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
  status TEXT NOT NULL DEFAULT 'Menunggu Persetujuan' CHECK (status IN ('Draft','Menunggu Persetujuan','Disetujui','Terkirim','Diarsipkan')),
  file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS surat_templates (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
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
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  username TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id INTEGER,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notulen_rapat (
  id SERIAL PRIMARY KEY,
  notulen_no TEXT NOT NULL UNIQUE,
  unit_code TEXT NOT NULL DEFAULT 'DPC-UP3PKU',
  meeting_title TEXT NOT NULL,
  meeting_date TEXT NOT NULL,
  meeting_time TEXT NOT NULL,
  meeting_place TEXT NOT NULL,
  attendees TEXT NOT NULL,
  note_taker TEXT NOT NULL,
  agenda TEXT NOT NULL,
  presenter TEXT NOT NULL,
  discussion TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Menunggu Persetujuan' CHECK (status IN ('Draft','Menunggu Persetujuan','Disetujui','Diarsipkan')),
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
  id SERIAL PRIMARY KEY,
  notulen_id INTEGER NOT NULL REFERENCES notulen_rapat(id) ON DELETE CASCADE,
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  caption TEXT DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS arsip_dokumen (
  id SERIAL PRIMARY KEY,
  archive_no TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  doc_number TEXT DEFAULT '',
  doc_date TEXT DEFAULT '',
  issuer TEXT DEFAULT '',
  scope TEXT NOT NULL DEFAULT 'semua_unit' CHECK (scope IN ('semua_unit','unit_sendiri')),
  unit_code TEXT NOT NULL DEFAULT 'DPD-RKR',
  description TEXT DEFAULT '',
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_surat_masuk_sync
  ON surat_masuk(unit_code, source_outgoing_id)
  WHERE source_outgoing_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_surat_masuk_unit ON surat_masuk(unit_code, received_date DESC);
CREATE INDEX IF NOT EXISTS idx_surat_keluar_unit ON surat_keluar(unit_code, letter_date DESC);
CREATE INDEX IF NOT EXISTS idx_disposisi_incoming ON disposisi(incoming_id);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notulen_date ON notulen_rapat(meeting_date DESC);
CREATE INDEX IF NOT EXISTS idx_arsip_cat_date ON arsip_dokumen(doc_date DESC, id DESC);
