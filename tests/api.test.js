'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');
const { sanitizeRichHtml } = require('../src/utils/sanitizeHtml');

async function startTestApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-sp-pln-test-'));
  const app = createApp({
    port: 0,
    host: '127.0.0.1',
    dataDir: tmpDir,
    uploadsDir: path.join(tmpDir, 'uploads'),
    dbPath: path.join(tmpDir, 'test.db'),
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    cleanup: async () => {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function extractCookie(res) {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) return '';
  return setCookie.split(';')[0];
}

test('AMS SP PLN end-to-end API, auth, RBAC, upload, and correspondence workflows', async () => {
  const { baseUrl, cleanup } = await startTestApp();

  try {
    // 1. Static assets serve cleanly
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.match(htmlText, /Serikat Pekerja/);

    const kopBgRes = await fetch(`${baseUrl}/assets/kop-bg.png`);
    assert.equal(kopBgRes.status, 200);
    assert.equal(kopBgRes.headers.get('content-type'), 'image/png');

    const logoRes = await fetch(`${baseUrl}/assets/logo-sp-pln.png`);
    assert.equal(logoRes.status, 200);
    assert.equal(logoRes.headers.get('content-type'), 'image/png');

    // 2. Unauthenticated API access is blocked
    const unauthRes = await fetch(`${baseUrl}/api/dashboard`);
    assert.equal(unauthRes.status, 401);

    // 3. Invalid login fails with 401
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
    });
    assert.equal(badLogin.status, 401);

    // 4. Login as admin succeeds with HttpOnly cookie
    const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'AdminSpPln2026!' }),
    });
    assert.equal(adminLogin.status, 200);
    const adminSetCookie = adminLogin.headers.get('set-cookie');
    assert.match(adminSetCookie, /HttpOnly/i);
    const adminCookie = extractCookie(adminLogin);

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(meRes.status, 200);
    const meData = await meRes.json();
    assert.equal(meData.user.username, 'admin');
    assert.equal(meData.org.unit_code, 'DPC-UP3PKU');

    // Verify templates list has Surat Tugas and removed LKS Bipartit aspirasi template
    const tplRes = await fetch(`${baseUrl}/api/templates`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(tplRes.status, 200);
    const tplNames = (await tplRes.json()).items.map((t) => t.name);
    assert.ok(tplNames.includes('Surat Tugas'));
    assert.ok(!tplNames.includes('Usulan / Penyampaian Aspirasi Pegawai (LKS Bipartit)'));

    // 5. Create incoming letter with multipart PDF attachment
    const form = new FormData();
    form.set('letter_no', '099/PLN-PUSAT/XII/2026');
    form.set('letter_date', '2026-12-29');
    form.set('received_date', '2026-12-30');
    form.set('sender', 'Direktorat Legal & HC PT PLN (Persero)');
    form.set('subject', 'Undangan Evaluasi PKB Akhir Tahun');
    form.set('priority', 'Segera');
    form.set('category', 'Hubungan Industrial');
    form.set('attachment', new Blob(['%PDF-1.4 dummy test pdf'], { type: 'application/pdf' }), 'undangan_pkb.pdf');

    const createInRes = await fetch(`${baseUrl}/api/incoming`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form,
    });
    assert.equal(createInRes.status, 201);
    const createdIn = (await createInRes.json()).item;
    assert.ok(createdIn.agenda_no.startsWith('SM-2026-'));
    assert.ok(createdIn.file_id > 0);

    // Download uploaded file
    const fileRes = await fetch(`${baseUrl}/api/files/${createdIn.file_id}`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(fileRes.status, 200);
    assert.equal(fileRes.headers.get('content-type'), 'application/pdf');
    assert.equal(await fileRes.text(), '%PDF-1.4 dummy test pdf');

    // 6. Admin creates disposition to pengurus (user id 3)
    const dispRes = await fetch(`${baseUrl}/api/dispositions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        incoming_id: createdIn.id,
        to_user_id: 3,
        target_bidang: 'Advokasi & Hukum',
        instruction: 'Siapkan bahan evaluasi pasal kesejahteraan.',
        due_date: '2026-12-31',
      }),
    });
    assert.equal(dispRes.status, 201);
    const createdDisp = (await dispRes.json()).item;

    // 7. Login as pengurus, verify RBAC restrictions and disposition progress update
    const pengurusLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'pengurus', password: 'PengurusSpPln2026!' }),
    });
    assert.equal(pengurusLogin.status, 200);
    const pengurusCookie = extractCookie(pengurusLogin);

    // Pengurus cannot list users (admin only)
    const forbiddenUsers = await fetch(`${baseUrl}/api/users`, {
      headers: { Cookie: pengurusCookie },
    });
    assert.equal(forbiddenUsers.status, 403);

    // Pengurus updates assigned disposition -> Selesai
    const updDisp = await fetch(`${baseUrl}/api/dispositions/${createdDisp.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: pengurusCookie },
      body: JSON.stringify({ status: 'Selesai', notes: 'Matriks evaluasi sudah siap.' }),
    });
    assert.equal(updDisp.status, 200);

    // Verify parent incoming letter status synced to 'Selesai'
    const inDetail = await fetch(`${baseUrl}/api/incoming/${createdIn.id}`, {
      headers: { Cookie: pengurusCookie },
    });
    assert.equal((await inDetail.json()).item.status, 'Selesai');

    // 8. Outgoing letter auto-numbering & approval-gated TTD/Cap workflow
    const nextNoRes = await fetch(
      `${baseUrl}/api/outgoing/next-number?letter_date=2026-12-30&unit_code=DPC-UP3PKU&classification_code=UND`,
      { headers: { Cookie: pengurusCookie } }
    );
    assert.equal(nextNoRes.status, 200);
    const nextNo = await nextNoRes.json();
    assert.match(nextNo.letterNo, /^\d{2,3}\/DPC-UP3PKU\/SP-PLN\/XII\/2026$/);

    // Unapproved letter cannot set digital TTD/Cap
    const blockedDigitalCreate = await fetch(`${baseUrl}/api/outgoing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: pengurusCookie },
      body: JSON.stringify({
        letter_date: '2026-12-30',
        classification_code: 'UND',
        recipient: 'Ketua DPD SP PLN',
        subject: 'Tes Blokir Digital Sebelum Approve',
        body: 'Isi surat tes',
        ttd_mode: 'digital',
      }),
    });
    assert.equal(blockedDigitalCreate.status, 400);

    const createOutRes = await fetch(`${baseUrl}/api/outgoing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: pengurusCookie },
      body: JSON.stringify({
        letter_date: '2026-12-30',
        classification_code: 'UND',
        recipient: 'Ketua DPD SP PLN se-Indonesia',
        subject: 'Undangan Konsolidasi Nasional',
        body: 'Dengan hormat, kami mengundang seluruh ketua DPD...',
        status: 'Disetujui', // Pengurus attempts direct approval -> should downgrade to Menunggu Persetujuan
      }),
    });
    assert.equal(createOutRes.status, 201);
    const createdOut = (await createOutRes.json()).item;
    assert.equal(createdOut.status, 'Menunggu Persetujuan');
    assert.equal(createdOut.ttd_mode, 'manual');
    assert.equal(createdOut.cap_mode, 'manual');

    // Cannot toggle signature-options before approval
    const blockedSignOpt = await fetch(`${baseUrl}/api/outgoing/${createdOut.id}/signature-options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ ttd_mode: 'digital', cap_mode: 'digital' }),
    });
    assert.equal(blockedSignOpt.status, 400);

    // Pengurus cannot approve via /status endpoint
    const pengurusApprove = await fetch(`${baseUrl}/api/outgoing/${createdOut.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: pengurusCookie },
      body: JSON.stringify({ status: 'Disetujui' }),
    });
    assert.equal(pengurusApprove.status, 403);

    // Ketua (pimpinan) logs in and approves with digital TTD & manual Cap
    const ketuaLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ketua', password: 'KetuaSpPln2026!' }),
    });
    const ketuaCookie = extractCookie(ketuaLogin);

    const ketuaApprove = await fetch(`${baseUrl}/api/outgoing/${createdOut.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ketuaCookie },
      body: JSON.stringify({ status: 'Disetujui', ttd_mode: 'digital' }),
    });
    assert.equal(ketuaApprove.status, 200);
    const approvedOut = (await ketuaApprove.json()).item;
    assert.equal(approvedOut.status, 'Disetujui');
    assert.equal(approvedOut.ttd_mode, 'digital');
    assert.equal(approvedOut.cap_mode, 'digital');
    assert.ok(approvedOut.digital_sign_token.startsWith('SPPLN-'));

    // Public QR verification endpoint returns Jabatan Pengirim, Nama, Nomor Surat, and Alamat Web Surat
    const verifyRes = await fetch(`${baseUrl}/api/verify?token=${encodeURIComponent(approvedOut.digital_sign_token)}`);
    assert.equal(verifyRes.status, 200);
    const verifyData = await verifyRes.json();
    assert.equal(verifyData.valid, true);
    assert.equal(verifyData.doc_type, 'Surat Keluar');
    assert.equal(verifyData.doc_no, approvedOut.letter_no);
    assert.equal(verifyData.jabatan_pengirim, 'KETUA DPC UP3 PEKANBARU');
    assert.equal(verifyData.signer_name, 'AHMAD AJI PRAYITNO, S.H');
    assert.ok(verifyData.verify_url.includes(`/verify?token=${encodeURIComponent(approvedOut.digital_sign_token)}`));

    const badVerify = await fetch(`${baseUrl}/api/verify?token=NOT-EXIST-123`);
    assert.equal(badVerify.status, 404);

    // Verify rich HTML formatting, ruler styles, spacing, fonts & Tab Stop classes are preserved while XSS is stripped
    const richBody = '<p style="text-indent: 1.25cm; line-height: 1.15; margin-top: 10pt; margin-bottom: 0px; text-align: justify" onclick="alert(1)">Isi <span style="font-family: \'Arial MT\', Arial, sans-serif; font-size: 12pt"><b>tebal</b></span> dan <i>miring</i></p><p class="letter-tab-row" style="margin-left: 1.25cm"><span class="letter-tab-label" style="width: 4cm">Waktu</span>: 13.30 WIB</p><script>alert(2)</script>';
    const cleanBody = sanitizeRichHtml(richBody);
    assert.match(cleanBody, /<b>tebal<\/b>/);
    assert.match(cleanBody, /<i>miring<\/i>/);
    assert.match(cleanBody, /font-family: &#39;Arial MT&#39;, Arial, sans-serif|font-family: 'Arial MT', Arial, sans-serif/);
    assert.match(cleanBody, /font-size: 12pt/);
    assert.match(cleanBody, /text-indent: 1\.25cm/);
    assert.match(cleanBody, /line-height: 1\.15/);
    assert.match(cleanBody, /margin-top: 10pt/);
    assert.match(cleanBody, /margin-bottom: 0px/);
    assert.match(cleanBody, /class="letter-tab-row"/);
    assert.match(cleanBody, /class="letter-tab-label"/);
    assert.match(cleanBody, /width: 4cm/);
    assert.ok(!cleanBody.includes('<script>'));
    assert.ok(!cleanBody.includes('onclick'));

    // After approval, switching between TTD Basah (manual) and TTD Digital (digital) succeeds
    const switchOptRes = await fetch(`${baseUrl}/api/outgoing/${createdOut.id}/signature-options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ketuaCookie },
      body: JSON.stringify({ ttd_mode: 'manual' }),
    });
    assert.equal(switchOptRes.status, 200);
    const switched = (await switchOptRes.json()).item;
    assert.equal(switched.ttd_mode, 'manual');
    assert.equal(switched.cap_mode, 'manual');

    // Upload signature image via data URL
    const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const uploadSigRes = await fetch(`${baseUrl}/api/settings/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ketuaCookie },
      body: JSON.stringify({
        asset_type: 'signature',
        data_url: `data:image/png;base64,${tinyPngBase64}`,
      }),
    });
    assert.equal(uploadSigRes.status, 200);
    assert.ok((await uploadSigRes.json()).org.signature_file_id > 0);

    // 9. Notulen Rapat (Minutes of Meeting) with multi-photo upload & approval workflow
    const notForm = new FormData();
    notForm.set('meeting_title', 'RAPAT KERJA');
    notForm.set('meeting_date', '2026-04-24');
    notForm.set('meeting_time', '09.00 WIB – selesai');
    notForm.set('meeting_place', 'Kantor UID Ruangan BINTAN');
    notForm.set('attendees', 'Ketua DPD\nSekretaris DPD');
    notForm.set('note_taker', 'Biro Kesekretariatan');
    notForm.set('agenda', 'Rapat Kerja Daerah');
    notForm.set('presenter', 'Sekretaris');
    notForm.set('discussion', '1. Pembahasan utama\n   a. Sub poin a\n   b. Sub poin b');
    const pngBytes = Buffer.from(tinyPngBase64, 'base64');
    notForm.append('photos', new Blob([pngBytes], { type: 'image/png' }), 'foto1.png');
    notForm.append('photos', new Blob([pngBytes], { type: 'image/png' }), 'foto2.png');

    const createNotRes = await fetch(`${baseUrl}/api/notulen`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: notForm,
    });
    assert.equal(createNotRes.status, 201);
    const createdNot = (await createNotRes.json()).item;
    assert.ok(createdNot.notulen_no.startsWith('NOT-2026-'));

    const notDetailRes = await fetch(`${baseUrl}/api/notulen/${createdNot.id}`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(notDetailRes.status, 200);
    const notDetail = await notDetailRes.json();
    assert.equal(notDetail.photos.length, 2);

    // Unapproved notulen cannot switch to digital TTD
    const blockedNotSign = await fetch(`${baseUrl}/api/notulen/${createdNot.id}/signature-options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ketuaCookie },
      body: JSON.stringify({ ttd_mode: 'digital', cap_mode: 'digital' }),
    });
    assert.equal(blockedNotSign.status, 400);

    // Ketua approves notulen
    const approveNotRes = await fetch(`${baseUrl}/api/notulen/${createdNot.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ketuaCookie },
      body: JSON.stringify({ status: 'Disetujui', ttd_mode: 'digital', cap_mode: 'manual' }),
    });
    assert.equal(approveNotRes.status, 200);
    assert.equal((await approveNotRes.json()).item.status, 'Disetujui');

    // 10. CSV Export returns valid CSV
    const csvRes = await fetch(`${baseUrl}/api/outgoing/export`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type'), /text\/csv/);
    const csvBody = await csvRes.text();
    assert.match(csvBody, /Undangan Konsolidasi Nasional/);

    // 10. Admin creates a new user and user logs in & changes password
    const newUserRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        username: 'sekretariat1',
        password: 'InitialPassword123',
        full_name: 'Budi Santoso',
        nip: '9001122Z',
        jabatan: 'Staf Kesekretariatan',
        bidang: 'Kesekretariatan',
        role: 'pengurus',
      }),
    });
    assert.equal(newUserRes.status, 201);

    const newUserLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'sekretariat1', password: 'InitialPassword123' }),
    });
    assert.equal(newUserLogin.status, 200);
    const newUserCookie = extractCookie(newUserLogin);

    const pwChange = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: newUserCookie },
      body: JSON.stringify({
        currentPassword: 'InitialPassword123',
        newPassword: 'UpdatedPassword456',
      }),
    });
    assert.equal(pwChange.status, 200);

    // Old password rejected, new password accepted
    const oldPwLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'sekretariat1', password: 'InitialPassword123' }),
    });
    assert.equal(oldPwLogin.status, 401);

    const newPwLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'sekretariat1', password: 'UpdatedPassword456' }),
    });
    assert.equal(newPwLogin.status, 200);

    // Logout revokes session
    const logoutCookie = extractCookie(newPwLogin);
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: logoutCookie },
    });
    assert.equal(logoutRes.status, 200);
    const afterLogoutMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: logoutCookie },
    });
    assert.equal(afterLogoutMe.status, 401);

    // 11. All 7 units (Ketua & Sekretariat), per-unit Ketua-only approval, and DPD -> DPC digital sync
    const unitCreds = [
      ['ketua_dpd', 'KetuaSpPln2026!', 'DPD-RKR'],
      ['sekretaris_dpd', 'SekretarisSpPln2026!', 'DPD-RKR'],
      ['wakil_sekretaris_dpd', 'SekretarisSpPln2026!', 'DPD-RKR'],
      ['sekretariat_dpd', 'SekretariatSpPln2026!', 'DPD-RKR'],
      ['sekretariat_pku', 'SekretariatSpPln2026!', 'DPC-UP3PKU'],
      ['ketua_bkn', 'KetuaSpPln2026!', 'DPC-UP3BKN'],
      ['sekretariat_bkn', 'SekretariatSpPln2026!', 'DPC-UP3BKN'],
      ['ketua_rgt', 'KetuaSpPln2026!', 'DPC-UP3RGT'],
      ['sekretariat_rgt', 'SekretariatSpPln2026!', 'DPC-UP3RGT'],
      ['ketua_dum', 'KetuaSpPln2026!', 'DPC-UP3DUM'],
      ['sekretariat_dum', 'SekretariatSpPln2026!', 'DPC-UP3DUM'],
      ['ketua_up2d', 'KetuaSpPln2026!', 'DPC-UP2DRKR'],
      ['sekretariat_up2d', 'SekretariatSpPln2026!', 'DPC-UP2DRKR'],
      ['ketua_tpi', 'KetuaSpPln2026!', 'DPC-UP3TPI'],
      ['sekretariat_tpi', 'SekretariatSpPln2026!', 'DPC-UP3TPI'],
    ];

    const unitCookies = {};
    for (const [uname, pass, expectedUnit] of unitCreds) {
      const lr = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: uname, password: pass }),
      });
      assert.equal(lr.status, 200, `Login failed for ${uname}`);
      const body = await lr.json();
      assert.equal(body.user.unit_code, expectedUnit);
      unitCookies[uname] = extractCookie(lr);
    }

    // Admin (non-pimpinan) cannot approve DPC-UP3PKU letter; only Ketua can approve
    const adminCreateOut = await fetch(`${baseUrl}/api/outgoing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        letter_date: '2026-12-30',
        classification_code: 'UMM',
        recipient_type: 'eksternal',
        recipient: 'Pihak Eksternal PT PLN',
        subject: 'Tes Harus ACC Ketua Sendiri',
        body: '<p>Isi surat tes</p>',
      }),
    });
    assert.equal(adminCreateOut.status, 201);
    const adminCreatedItem = (await adminCreateOut.json()).item;
    assert.equal(adminCreatedItem.status, 'Menunggu Persetujuan');

    const adminSelfApprove = await fetch(`${baseUrl}/api/outgoing/${adminCreatedItem.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ status: 'Disetujui' }),
    });
    assert.equal(adminSelfApprove.status, 403);

    // Ketua of another unit (ketua_dpd) cannot approve DPC-UP3PKU letter
    const wrongUnitApprove = await fetch(`${baseUrl}/api/outgoing/${adminCreatedItem.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: unitCookies.ketua_dpd },
      body: JSON.stringify({ status: 'Disetujui' }),
    });
    assert.equal(wrongUnitApprove.status, 404);

    // Sekretariat DPD creates internal letter from DPD-RKR targeting DPC-UP3DUM & DPC-UP3PKU
    const dpdCreateInternal = await fetch(`${baseUrl}/api/outgoing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: unitCookies.sekretariat_dpd },
      body: JSON.stringify({
        letter_date: '2026-12-30',
        classification_code: 'EDR',
        recipient_type: 'internal',
        recipient_units: ['DPC-UP3DUM', 'DPC-UP3PKU'],
        subject: 'Instruksi Konsolidasi DPD ke DPC Dumai & Pekanbaru',
        body: '<p>Dimohon seluruh jajaran DPC menindaklanjuti instruksi DPD.</p>',
      }),
    });
    assert.equal(dpdCreateInternal.status, 201);
    const dpdLetter = (await dpdCreateInternal.json()).item;
    assert.equal(dpdLetter.unit_code, 'DPD-RKR');
    assert.equal(dpdLetter.status, 'Menunggu Persetujuan');

    // Before Ketua DPD approves, DPC Dumai has NOT received it
    const dumInBefore = await fetch(`${baseUrl}/api/incoming`, {
      headers: { Cookie: unitCookies.ketua_dum },
    });
    const dumItemsBefore = (await dumInBefore.json()).items;
    assert.ok(!dumItemsBefore.some((x) => x.source_outgoing_id === dpdLetter.id));

    // Sekretariat DPD cannot approve DPD letter
    const sekDpdApprove = await fetch(`${baseUrl}/api/outgoing/${dpdLetter.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: unitCookies.sekretariat_dpd },
      body: JSON.stringify({ status: 'Disetujui' }),
    });
    assert.equal(sekDpdApprove.status, 403);

    // Ketua DPD approves with digital signature -> syncs digitally to DPC-UP3DUM and DPC-UP3PKU, NOT DPC-UP3BKN
    const ketuaDpdApprove = await fetch(`${baseUrl}/api/outgoing/${dpdLetter.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: unitCookies.ketua_dpd },
      body: JSON.stringify({ status: 'Disetujui', ttd_mode: 'digital' }),
    });
    assert.equal(ketuaDpdApprove.status, 200);

    const dumInAfter = await fetch(`${baseUrl}/api/incoming`, {
      headers: { Cookie: unitCookies.ketua_dum },
    });
    const dumItemsAfter = (await dumInAfter.json()).items;
    const syncedForDum = dumItemsAfter.find((x) => x.source_outgoing_id === dpdLetter.id);
    assert.ok(syncedForDum, 'Ketua DPC Dumai should receive synced digital letter');
    assert.equal(syncedForDum.is_read, 0);
    assert.equal(syncedForDum.source_unit_code, 'DPD-RKR');

    // Opening incoming detail returns full digital_letter + sender_org and marks is_read = 1
    const dumDetailRes = await fetch(`${baseUrl}/api/incoming/${syncedForDum.id}`, {
      headers: { Cookie: unitCookies.ketua_dum },
    });
    assert.equal(dumDetailRes.status, 200);
    const dumDetail = await dumDetailRes.json();
    assert.equal(dumDetail.item.is_read, 1);
    assert.equal(dumDetail.digital_letter.letter_no, dpdLetter.letter_no);
    assert.equal(dumDetail.sender_org.unit_code, 'DPD-RKR');

    const pkuInAfter = await fetch(`${baseUrl}/api/incoming`, {
      headers: { Cookie: ketuaCookie },
    });
    assert.ok((await pkuInAfter.json()).items.some((x) => x.source_outgoing_id === dpdLetter.id));

    const bknInAfter = await fetch(`${baseUrl}/api/incoming`, {
      headers: { Cookie: unitCookies.ketua_bkn },
    });
    assert.ok(!(await bknInAfter.json()).items.some((x) => x.source_outgoing_id === dpdLetter.id));

    // 12. Approved letter cannot be edited; only Super Admin can revert approval, and only Super Admin can delete incoming letters
    const superLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'superadmin', password: 'SuperAdminSpPln2026!' }),
    });
    assert.equal(superLogin.status, 200);
    const superUser = (await superLogin.json()).user;
    assert.equal(superUser.role, 'super_admin');
    const superCookie = extractCookie(superLogin);

    // Regular users and even Super Admin cannot directly edit an approved letter
    const blockedEditApproved = await fetch(`${baseUrl}/api/outgoing/${dpdLetter.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: unitCookies.ketua_dpd },
      body: JSON.stringify({ subject: 'Mencoba Edit Setelah Approve' }),
    });
    assert.equal(blockedEditApproved.status, 403);

    // Non-Super Admin (including Ketua) cannot revert an approved letter
    const ketuaRevertBlocked = await fetch(`${baseUrl}/api/outgoing/${dpdLetter.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: unitCookies.ketua_dpd },
      body: JSON.stringify({ status: 'Menunggu Persetujuan' }),
    });
    assert.equal(ketuaRevertBlocked.status, 403);

    // Super Admin reverts approval -> letter becomes editable again
    const superRevertOk = await fetch(`${baseUrl}/api/outgoing/${dpdLetter.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({ status: 'Menunggu Persetujuan' }),
    });
    assert.equal(superRevertOk.status, 200);
    assert.equal((await superRevertOk.json()).item.status, 'Menunggu Persetujuan');

    const editAfterRevert = await fetch(`${baseUrl}/api/outgoing/${dpdLetter.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: unitCookies.sekretariat_dpd },
      body: JSON.stringify({ subject: 'Perihal Diperbarui Setelah Revert Super Admin' }),
    });
    assert.equal(editAfterRevert.status, 200);
    assert.equal((await editAfterRevert.json()).item.subject, 'Perihal Diperbarui Setelah Revert Super Admin');

    // Only Super Admin can delete incoming letters (admin and ketua get 403)
    const adminDelIn = await fetch(`${baseUrl}/api/incoming/${createdIn.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    assert.equal(adminDelIn.status, 403);

    const ketuaDelIn = await fetch(`${baseUrl}/api/incoming/${createdIn.id}`, {
      method: 'DELETE',
      headers: { Cookie: ketuaCookie },
    });
    assert.equal(ketuaDelIn.status, 403);

    const superDelIn = await fetch(`${baseUrl}/api/incoming/${createdIn.id}`, {
      method: 'DELETE',
      headers: { Cookie: superCookie },
    });
    assert.equal(superDelIn.status, 200);

    // 13. Incoming letters are visible ONLY to Ketua & Sekretariatan until Ketua disposes to target user
    const dpcPkuOutToDpd = await fetch(`${baseUrl}/api/outgoing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: unitCookies.sekretariat_pku },
      body: JSON.stringify({
        letter_date: '2026-12-31',
        classification_code: 'AUD',
        recipient_type: 'internal',
        recipient_units: ['DPD-RKR'],
        subject: 'Permohonan Audiensi DPC Pekanbaru ke DPD',
        body: '<p>Mohon jadwal audiensi.</p>',
      }),
    });
    assert.equal(dpcPkuOutToDpd.status, 201);
    const pkuToDpdItem = (await dpcPkuOutToDpd.json()).item;

    const pkuKetuaAcc = await fetch(`${baseUrl}/api/outgoing/${pkuToDpdItem.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ketuaCookie },
      body: JSON.stringify({ status: 'Disetujui', ttd_mode: 'digital' }),
    });
    assert.equal(pkuKetuaAcc.status, 200);

    // Ketua DPD and Sekretariat DPD see the incoming letter directly
    const dpdKetuaIn = await (await fetch(`${baseUrl}/api/incoming`, { headers: { Cookie: unitCookies.ketua_dpd } })).json();
    const dpdSekretariatIn = await (await fetch(`${baseUrl}/api/incoming`, { headers: { Cookie: unitCookies.sekretariat_dpd } })).json();
    const syncedDpdLetter = dpdKetuaIn.items.find((x) => x.source_outgoing_id === pkuToDpdItem.id);
    assert.ok(syncedDpdLetter, 'Ketua DPD must see incoming letter directly');
    assert.ok(dpdSekretariatIn.items.some((x) => x.source_outgoing_id === pkuToDpdItem.id), 'Sekretariat DPD must see incoming letter directly');

    // Sekretaris DPD and Wakil Sekretaris DPD do NOT see the incoming letter before Ketua disposes to them
    const sekDpdInBefore = await (await fetch(`${baseUrl}/api/incoming`, { headers: { Cookie: unitCookies.sekretaris_dpd } })).json();
    const wasekDpdInBefore = await (await fetch(`${baseUrl}/api/incoming`, { headers: { Cookie: unitCookies.wakil_sekretaris_dpd } })).json();
    assert.equal(sekDpdInBefore.items.length, 0);
    assert.equal(wasekDpdInBefore.items.length, 0);

    const sekDpdBlockedDetail = await fetch(`${baseUrl}/api/incoming/${syncedDpdLetter.id}`, {
      headers: { Cookie: unitCookies.sekretaris_dpd },
    });
    assert.equal(sekDpdBlockedDetail.status, 403);

    // Non-Ketua/Non-Sekretariat cannot record manual incoming letter directly
    const sekDpdBlockedCreate = await fetch(`${baseUrl}/api/incoming`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: unitCookies.sekretaris_dpd },
      body: JSON.stringify({
        letter_no: '99/EXT/2026',
        letter_date: '2026-12-31',
        sender: 'Eksternal',
        subject: 'Tes Blokir',
      }),
    });
    assert.equal(sekDpdBlockedCreate.status, 403);

    // Ketua DPD creates disposition to Sekretaris DPD -> NOW Sekretaris DPD sees it, Wakil Sekretaris still does not
    const dirData = await (await fetch(`${baseUrl}/api/users/directory`, { headers: { Cookie: unitCookies.ketua_dpd } })).json();
    const sekDpdUser = dirData.items.find((u) => u.username === 'sekretaris_dpd');
    assert.ok(sekDpdUser);

    const dpdDispRes = await fetch(`${baseUrl}/api/dispositions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: unitCookies.ketua_dpd },
      body: JSON.stringify({
        incoming_id: syncedDpdLetter.id,
        to_user_id: sekDpdUser.id,
        target_bidang: 'Kesekretariatan',
        instruction: 'Mohon jadwalkan audiensi bersama DPC Pekanbaru.',
      }),
    });
    assert.equal(dpdDispRes.status, 201);

    const sekDpdInAfter = await (await fetch(`${baseUrl}/api/incoming`, { headers: { Cookie: unitCookies.sekretaris_dpd } })).json();
    assert.ok(sekDpdInAfter.items.some((x) => x.id === syncedDpdLetter.id), 'Sekretaris DPD should see incoming letter after disposition');
    const sekDpdAllowedDetail = await fetch(`${baseUrl}/api/incoming/${syncedDpdLetter.id}`, {
      headers: { Cookie: unitCookies.sekretaris_dpd },
    });
    assert.equal(sekDpdAllowedDetail.status, 200);
    assert.equal((await sekDpdAllowedDetail.json()).digital_letter.letter_no, pkuToDpdItem.letter_no);

    const wasekDpdInAfter = await (await fetch(`${baseUrl}/api/incoming`, { headers: { Cookie: unitCookies.wakil_sekretaris_dpd } })).json();
    assert.equal(wasekDpdInAfter.items.length, 0);

    // 14. Arsip Berkas Penting (SK, Aturan PLN, Aturan Ketenagakerjaan)
    const arsForm1 = new FormData();
    arsForm1.set('title', 'SK Pengurus DPD SP PLN UID RKR 2026-2030');
    arsForm1.set('category', 'Surat Keputusan (SK)');
    arsForm1.set('doc_number', '001/KEP-DPP/SP-PLN/2026');
    arsForm1.set('doc_date', '2026-05-01');
    arsForm1.set('issuer', 'DPP SP PLN');
    arsForm1.set('scope', 'semua_unit');
    arsForm1.set('description', 'Surat keputusan resmi pengangkatan pengurus DPD.');
    arsForm1.set('file', new Blob(['%PDF-1.4 SK dummy'], { type: 'application/pdf' }), 'sk_dpd.pdf');

    const createArs1 = await fetch(`${baseUrl}/api/archives`, {
      method: 'POST',
      headers: { Cookie: unitCookies.ketua_dpd },
      body: arsForm1,
    });
    assert.equal(createArs1.status, 201);
    const ars1 = (await createArs1.json()).item;
    assert.ok(ars1.archive_no.startsWith('ARS-2026-'));

    const arsForm2 = new FormData();
    arsForm2.set('title', 'Catatan Internal Negosiasi Bipartit Dumai');
    arsForm2.set('category', 'Perjanjian / MoU / Bipartit');
    arsForm2.set('scope', 'unit_sendiri');
    arsForm2.set('file', new Blob(['%PDF-1.4 Dumai internal'], { type: 'application/pdf' }), 'bipartit_dumai.pdf');

    const createArs2 = await fetch(`${baseUrl}/api/archives`, {
      method: 'POST',
      headers: { Cookie: unitCookies.ketua_dum },
      body: arsForm2,
    });
    assert.equal(createArs2.status, 201);
    const ars2 = (await createArs2.json()).item;

    // Bangkinang sees semua_unit archive (ars1), NOT Dumai's unit_sendiri archive (ars2)
    const bknArsList = await (await fetch(`${baseUrl}/api/archives`, { headers: { Cookie: unitCookies.ketua_bkn } })).json();
    assert.ok(bknArsList.items.some((x) => x.id === ars1.id));
    assert.ok(!bknArsList.items.some((x) => x.id === ars2.id));

    // Other unit cannot delete DPD shared archive, uploader/Super Admin can
    const otherDelArs = await fetch(`${baseUrl}/api/archives/${ars1.id}`, {
      method: 'DELETE',
      headers: { Cookie: unitCookies.ketua_bkn },
    });
    assert.equal(otherDelArs.status, 403);

    const updArs1 = await fetch(`${baseUrl}/api/archives/${ars1.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: unitCookies.ketua_dpd },
      body: JSON.stringify({ title: 'SK Pengurus DPD SP PLN UID RKR (Revisi)' }),
    });
    assert.equal(updArs1.status, 200);
    assert.equal((await updArs1.json()).item.title, 'SK Pengurus DPD SP PLN UID RKR (Revisi)');

    const delArs2 = await fetch(`${baseUrl}/api/archives/${ars2.id}`, {
      method: 'DELETE',
      headers: { Cookie: superCookie },
    });
    assert.equal(delArs2.status, 200);
  } finally {
    await cleanup();
  }
});
