'use strict';

const ROMAN_MONTHS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

function toRomanMonth(dateStr) {
  const d = dateStr ? new Date(dateStr) : new Date();
  const monthIdx = Number.isNaN(d.getTime()) ? new Date().getMonth() : d.getMonth();
  return ROMAN_MONTHS[monthIdx] || 'I';
}

function extractYear(dateStr) {
  if (typeof dateStr === 'string' && /^\d{4}/.test(dateStr)) {
    return Number(dateStr.slice(0, 4));
  }
  return new Date().getFullYear();
}

function pad2(num) {
  return String(num).padStart(2, '0');
}

function pad3(num) {
  return String(num).padStart(3, '0');
}

function pad4(num) {
  return String(num).padStart(4, '0');
}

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

function getNextIncomingAgendaNo(db, receivedDate) {
  const year = extractYear(receivedDate);
  const prefix = `SM-${year}-`;
  const row = db.prepare(`
    SELECT agenda_no FROM surat_masuk
    WHERE agenda_no LIKE ?
    ORDER BY id DESC LIMIT 1
  `).get(`${prefix}%`);

  let nextNum = 1;
  if (row && row.agenda_no) {
    const tail = Number(row.agenda_no.slice(prefix.length));
    if (!Number.isNaN(tail)) nextNum = tail + 1;
  }
  while (db.prepare('SELECT 1 FROM surat_masuk WHERE agenda_no = ?').get(`${prefix}${pad4(nextNum)}`)) {
    nextNum += 1;
  }
  return `${prefix}${pad4(nextNum)}`;
}

function getNextOutgoingDetails(db, letterDate, unitCode, classificationCode, pattern) {
  const year = extractYear(letterDate);
  const roman = toRomanMonth(letterDate);
  const cleanUnit = (unitCode || 'DPC-UP3PKU').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'DPC-UP3PKU';
  const cleanClass = (classificationCode || 'UMM').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'UMM';

  const org = db.prepare('SELECT letter_no_format FROM org_settings WHERE id = 1').get();
  const activePattern = pattern || (org && org.letter_no_format) || '{SEQ}/{UNIT}/SP-PLN/{ROMAN}/{YEAR}';

  const maxRow = db.prepare(`
    SELECT COALESCE(MAX(seq_number), 0) AS max_seq
    FROM surat_keluar
    WHERE year = ? AND unit_code = ?
  `).get(year, cleanUnit);

  let seqNumber = (maxRow?.max_seq || 0) + 1;
  let letterNo = formatLetterNumber(activePattern, {
    seqNumber,
    unitCode: cleanUnit,
    classificationCode: cleanClass,
    roman,
    year,
  });

  while (db.prepare('SELECT 1 FROM surat_keluar WHERE letter_no = ?').get(letterNo)) {
    seqNumber += 1;
    letterNo = formatLetterNumber(activePattern, {
      seqNumber,
      unitCode: cleanUnit,
      classificationCode: cleanClass,
      roman,
      year,
    });
  }

  const agendaPrefix = `SK-${year}-`;
  const lastAgenda = db.prepare(`
    SELECT agenda_no FROM surat_keluar
    WHERE agenda_no LIKE ?
    ORDER BY id DESC LIMIT 1
  `).get(`${agendaPrefix}%`);

  let agendaSeq = 1;
  if (lastAgenda && lastAgenda.agenda_no) {
    const tail = Number(lastAgenda.agenda_no.slice(agendaPrefix.length));
    if (!Number.isNaN(tail)) agendaSeq = tail + 1;
  }
  while (db.prepare('SELECT 1 FROM surat_keluar WHERE agenda_no = ?').get(`${agendaPrefix}${pad4(agendaSeq)}`)) {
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

module.exports = {
  toRomanMonth,
  extractYear,
  getNextIncomingAgendaNo,
  getNextOutgoingDetails,
};
