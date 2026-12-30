'use strict';

const { sendJson, sendError, readJsonBody, logAudit } = require('../utils/http');

function handleListTemplates(req, res, ctx) {
  const items = ctx.db.prepare('SELECT * FROM surat_templates ORDER BY id ASC').all();
  sendJson(res, 200, { items });
}

async function handleCreateTemplate(req, res, ctx) {
  if (ctx.user.role !== 'admin') {
    return sendError(res, 403, 'Hanya Admin/Sekretaris yang dapat mengelola template surat.');
  }

  const body = await readJsonBody(req);
  const name = String(body.name || '').trim();
  const classificationCode = String(body.classification_code || 'UMM').trim().toUpperCase();
  const category = String(body.category || 'Umum').trim();
  const defaultSubject = String(body.default_subject || '').trim();
  const defaultAttachment = String(body.default_attachment || '-').trim();
  const bodyTemplate = String(body.body_template || '').trim();
  const defaultTembusan = String(body.default_tembusan || '').trim();

  if (!name || !defaultSubject || !bodyTemplate) {
    return sendError(res, 400, 'Nama template, perihal default, dan isi template wajib diisi.');
  }

  const result = ctx.db.prepare(`
    INSERT INTO surat_templates (
      name, classification_code, category, default_subject, default_attachment, body_template, default_tembusan
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(name, classificationCode, category, defaultSubject, defaultAttachment, bodyTemplate, defaultTembusan);

  const id = Number(result.lastInsertRowid);
  logAudit(ctx.db, ctx.user, 'CREATE', 'surat_template', id, `Tambah template surat: ${name}`);
  const item = ctx.db.prepare('SELECT * FROM surat_templates WHERE id = ?').get(id);
  sendJson(res, 201, { item });
}

module.exports = {
  handleListTemplates,
  handleCreateTemplate,
};
