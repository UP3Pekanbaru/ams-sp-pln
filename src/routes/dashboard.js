'use strict';

const { sendJson } = require('../utils/http');
const { canReceiveIncomingDirectly } = require('../utils/orgUnits');

function handleDashboard(req, res, ctx) {
  const { db, user } = ctx;
  const now = new Date();
  const currentMonthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const isSuper = user.role === 'super_admin';
  const directIncoming = canReceiveIncomingDirectly(user);
  const unitCode = user.unit_code || 'DPC-UP3PKU';

  const unitCondSm = isSuper ? '1=1' : 'sm.unit_code = ?';
  const unitCondSk = isSuper ? '1=1' : 'sk.unit_code = ?';
  const unitArgs = isSuper ? [] : [unitCode];

  const smAccessCond = directIncoming
    ? unitCondSm
    : `${unitCondSm} AND EXISTS (SELECT 1 FROM disposisi d WHERE d.incoming_id = sm.id AND d.to_user_id = ?)`;
  const smAccessArgs = directIncoming ? unitArgs : [...unitArgs, user.id];

  const totalIncoming = db.prepare(`SELECT COUNT(*) AS cnt FROM surat_masuk sm WHERE ${smAccessCond}`).get(...smAccessArgs).cnt;
  const totalOutgoing = db.prepare(`SELECT COUNT(*) AS cnt FROM surat_keluar sk WHERE ${unitCondSk}`).get(...unitArgs).cnt;
  const incomingMonth = db.prepare(`SELECT COUNT(*) AS cnt FROM surat_masuk sm WHERE ${smAccessCond} AND sm.received_date LIKE ?`).get(...smAccessArgs, `${currentMonthPrefix}%`).cnt;
  const outgoingMonth = db.prepare(`SELECT COUNT(*) AS cnt FROM surat_keluar sk WHERE ${unitCondSk} AND sk.letter_date LIKE ?`).get(...unitArgs, `${currentMonthPrefix}%`).cnt;
  const dispScopeCond = directIncoming ? unitCondSm : `${unitCondSm} AND d.to_user_id = ?`;
  const dispScopeArgs = directIncoming ? unitArgs : [...unitArgs, user.id];
  const pendingDispositions = db.prepare(`
    SELECT COUNT(*) AS cnt FROM disposisi d
    JOIN surat_masuk sm ON sm.id = d.incoming_id
    WHERE ${dispScopeCond} AND d.status != 'Selesai'
  `).get(...dispScopeArgs).cnt;
  const myPendingDispositions = db.prepare("SELECT COUNT(*) AS cnt FROM disposisi WHERE to_user_id = ? AND status != 'Selesai'").get(user.id).cnt;
  const waitingApproval = db.prepare(`SELECT COUNT(*) AS cnt FROM surat_keluar sk WHERE ${unitCondSk} AND sk.status = 'Menunggu Persetujuan'`).get(...unitArgs).cnt;
  const unreadIncomingDigital = db.prepare(`SELECT COUNT(*) AS cnt FROM surat_masuk sm WHERE ${smAccessCond} AND sm.source_outgoing_id IS NOT NULL AND sm.is_read = 0`).get(...smAccessArgs).cnt;

  const recentIncoming = db.prepare(`
    SELECT sm.id, sm.agenda_no, sm.letter_no, sm.received_date, sm.sender, sm.subject, sm.priority, sm.status,
           sm.unit_code, sm.source_outgoing_id, sm.source_unit_code, sm.is_read
    FROM surat_masuk sm
    WHERE ${smAccessCond}
    ORDER BY sm.received_date DESC, sm.id DESC
    LIMIT 5
  `).all(...smAccessArgs);

  const recentOutgoing = db.prepare(`
    SELECT sk.id, sk.agenda_no, sk.letter_no, sk.letter_date, sk.unit_code, sk.recipient, sk.subject, sk.priority, sk.status
    FROM surat_keluar sk
    WHERE ${unitCondSk}
    ORDER BY sk.letter_date DESC, sk.id DESC
    LIMIT 5
  `).all(...unitArgs);

  const pendingDispList = db.prepare(`
    SELECT d.id, d.incoming_id, d.target_bidang, d.instruction, d.due_date, d.status,
           sm.agenda_no, sm.subject, sm.sender,
           u.full_name AS to_user_name
    FROM disposisi d
    JOIN surat_masuk sm ON sm.id = d.incoming_id
    LEFT JOIN users u ON u.id = d.to_user_id
    WHERE ${dispScopeCond} AND d.status != 'Selesai'
    ORDER BY d.id DESC
    LIMIT 6
  `).all(...dispScopeArgs);

  const categoryStats = db.prepare(`
    SELECT category, COUNT(*) AS total FROM (
      SELECT sm.category FROM surat_masuk sm WHERE ${smAccessCond}
      UNION ALL
      SELECT sk.category FROM surat_keluar sk WHERE ${unitCondSk}
    )
    GROUP BY category
    ORDER BY total DESC
    LIMIT 6
  `).all(...smAccessArgs, ...unitArgs);

  sendJson(res, 200, {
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
    categoryStats,
  });
}

module.exports = { handleDashboard };
