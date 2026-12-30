'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readRawBody, readJsonBody } = require('./http');

function parseContentDisposition(headerValue) {
  const result = {};
  const nameMatch = headerValue.match(/\bname="([^"]+)"/i);
  if (nameMatch) result.name = nameMatch[1];
  const fileMatch = headerValue.match(/\bfilename="([^"]*)"/i);
  if (fileMatch) result.filename = fileMatch[1];
  return result;
}

function parseMultipartBuffer(buffer, boundary) {
  const fields = {};
  const files = {};
  const fileArrays = {};
  const boundaryBuf = Buffer.from(`--${boundary}`);
  const headerEndSep = Buffer.from('\r\n\r\n');

  let pos = buffer.indexOf(boundaryBuf);
  while (pos !== -1) {
    pos += boundaryBuf.length;
    // Check closing boundary "--"
    if (buffer[pos] === 45 && buffer[pos + 1] === 45) break;
    // Skip CRLF after boundary
    if (buffer[pos] === 13 && buffer[pos + 1] === 10) pos += 2;

    const headerEnd = buffer.indexOf(headerEndSep, pos);
    if (headerEnd === -1) break;

    const headersStr = buffer.slice(pos, headerEnd).toString('utf8');
    const bodyStart = headerEnd + headerEndSep.length;
    const nextBoundary = buffer.indexOf(boundaryBuf, bodyStart);
    if (nextBoundary === -1) break;

    // Strip trailing CRLF before next boundary
    let bodyEnd = nextBoundary;
    if (buffer[bodyEnd - 2] === 13 && buffer[bodyEnd - 1] === 10) {
      bodyEnd -= 2;
    }

    const partData = buffer.slice(bodyStart, bodyEnd);
    const headerLines = headersStr.split('\r\n');
    let disposition = {};
    let contentType = 'application/octet-stream';

    for (const line of headerLines) {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      const key = line.slice(0, colonIdx).trim().toLowerCase();
      const val = line.slice(colonIdx + 1).trim();
      if (key === 'content-disposition') {
        disposition = parseContentDisposition(val);
      } else if (key === 'content-type') {
        contentType = val.split(';')[0].trim().toLowerCase();
      }
    }

    if (disposition.name) {
      if (disposition.filename !== undefined && disposition.filename !== '') {
        const fileObj = {
          originalName: path.basename(disposition.filename),
          mimeType: contentType,
          buffer: partData,
        };
        files[disposition.name] = fileObj;
        if (!fileArrays[disposition.name]) fileArrays[disposition.name] = [];
        fileArrays[disposition.name].push(fileObj);
      } else if (disposition.filename === undefined) {
        fields[disposition.name] = partData.toString('utf8');
      }
    }

    pos = nextBoundary;
  }

  return { fields, files, fileArrays };
}

async function parseRequestPayload(req, config) {
  const contentType = (req.headers['content-type'] || '').toLowerCase();
  if (contentType.startsWith('multipart/form-data')) {
    const boundaryMatch = req.headers['content-type'].match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
    if (!boundaryMatch) {
      throw Object.assign(new Error('Boundary multipart tidak ditemukan'), { statusCode: 400 });
    }
    const boundary = boundaryMatch[1] || boundaryMatch[2];
    const raw = await readRawBody(req, config.maxUploadBytes);
    return parseMultipartBuffer(raw, boundary);
  }
  const fields = await readJsonBody(req);
  return { fields, files: {}, fileArrays: {} };
}

function saveUploadedFile(db, config, uploadedFile, userId) {
  if (!uploadedFile) return null;
  const ext = path.extname(uploadedFile.originalName || '').toLowerCase();
  if (!config.allowedExtensions.has(ext)) {
    throw Object.assign(
      new Error(`Format file tidak didukung (${ext || 'tanpa ekstensi'}). Gunakan PDF, PNG, JPG, WEBP, atau DOC/DOCX.`),
      { statusCode: 400 }
    );
  }
  if (uploadedFile.buffer.length === 0) {
    throw Object.assign(new Error('File lampiran kosong'), { statusCode: 400 });
  }
  if (uploadedFile.buffer.length > config.maxUploadBytes) {
    throw Object.assign(new Error('Ukuran file lampiran melebihi 10 MB'), { statusCode: 413 });
  }

  fs.mkdirSync(config.uploadsDir, { recursive: true });
  const storedName = `${Date.now()}-${crypto.randomUUID()}${ext}`;
  const fullPath = path.join(config.uploadsDir, storedName);
  fs.writeFileSync(fullPath, uploadedFile.buffer);

  const safeOriginal = uploadedFile.originalName.replace(/[^\w.\- ()]/g, '_').slice(0, 180) || `lampiran${ext}`;
  const mime = config.allowedMimeTypes.has(uploadedFile.mimeType)
    ? uploadedFile.mimeType
    : ext === '.pdf'
      ? 'application/pdf'
      : 'application/octet-stream';

  const result = db.prepare(`
    INSERT INTO files (original_name, stored_name, mime_type, size_bytes, uploaded_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(safeOriginal, storedName, mime, uploadedFile.buffer.length, userId, new Date().toISOString());

  return Number(result.lastInsertRowid);
}

module.exports = {
  parseRequestPayload,
  saveUploadedFile,
};
