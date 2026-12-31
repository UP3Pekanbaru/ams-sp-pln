import crypto from 'node:crypto';
import path from 'node:path';
import { getStore } from '@netlify/blobs';
import { qOne } from './db.mjs';

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.doc', '.docx']);
const ALLOWED_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

function getUploadsStore() {
  return getStore('ams-uploads');
}

export async function saveUploadedFileBlob(db, fileOrObj, userId) {
  if (!fileOrObj) return null;
  const originalName = path.basename(String(fileOrObj.name || fileOrObj.originalName || 'lampiran.bin'));
  const ext = path.extname(originalName).toLowerCase();
  const mimeType = String(fileOrObj.type || fileOrObj.mimeType || 'application/octet-stream').toLowerCase();

  let buffer;
  if (fileOrObj.buffer) {
    buffer = Buffer.from(fileOrObj.buffer);
  } else if (typeof fileOrObj.arrayBuffer === 'function') {
    buffer = Buffer.from(await fileOrObj.arrayBuffer());
  } else {
    throw Object.assign(new Error('Berkas tidak terbaca.'), { statusCode: 400 });
  }

  if (buffer.length === 0) {
    throw Object.assign(new Error('Berkas kosong tidak dapat diunggah.'), { statusCode: 400 });
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw Object.assign(new Error('Ukuran berkas melebihi batas maksimum 10 MB.'), { statusCode: 400 });
  }
  if (!ALLOWED_EXTS.has(ext) || !ALLOWED_MIMES.has(mimeType)) {
    throw Object.assign(new Error('Format berkas tidak didukung. Gunakan PDF, PNG, JPG, WEBP, DOC, atau DOCX.'), { statusCode: 400 });
  }

  const storedName = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
  const store = getUploadsStore();
  await store.set(storedName, buffer, {
    metadata: { originalName, mimeType },
  });

  const row = await qOne(
    db,
    `INSERT INTO files (original_name, stored_name, mime_type, size_bytes, uploaded_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [originalName, storedName, mimeType, buffer.length, userId, new Date().toISOString()]
  );
  return row.id;
}

export async function readUploadedFileBlob(storedName) {
  const store = getUploadsStore();
  return store.get(storedName, { type: 'arrayBuffer' });
}
