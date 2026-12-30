'use strict';

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, statusCode, message, details) {
  const payload = { error: message };
  if (details !== undefined) {
    payload.details = details;
  }
  sendJson(res, statusCode, payload);
}

function readRawBody(req, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(Object.assign(new Error('Ukuran request melebihi batas maksimum'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  const buf = await readRawBody(req, maxBytes);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Format JSON tidak valid'), { statusCode: 400 });
  }
}

function csvEscape(val) {
  const str = val === null || val === undefined ? '' : String(val);
  // Mitigate CSV formula injection
  const safe = /^[=+\-@]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function buildCsv(headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvEscape).join(','));
  }
  // UTF-8 BOM for clean opening in Microsoft Excel
  return '\uFEFF' + lines.join('\r\n');
}

function logAudit(db, user, action, entityType, entityId, detail) {
  try {
    db.prepare(`
      INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, detail, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      user ? user.id : null,
      user ? user.username : 'system',
      action,
      entityType,
      entityId ?? null,
      detail,
      new Date().toISOString()
    );
  } catch {
    // Do not fail primary request if audit log insert hits an unexpected issue
  }
}

module.exports = {
  sendJson,
  sendError,
  readRawBody,
  readJsonBody,
  buildCsv,
  logAudit,
};
