import { apiRequest } from './api.js';
import { renderQrSvg } from './qr.js';

const state = {
  user: null,
  org: null,
  units: [],
  route: 'dashboard',
  templates: [],
  directory: [],
  _syncTimer: null,
  _lastUnreadDigital: null,
  filters: {
    incoming: { q: '', status: '', priority: '' },
    outgoing: { q: '', status: '', priority: '' },
    notulen: { q: '', status: '' },
    archives: { q: '', category: '', scope: '' },
    dispositions: { mine: '0', status: '' },
  },
};

const ROUTE_META = {
  dashboard: { title: 'Dashboard', subtitle: 'Ringkasan korespondensi Serikat Pekerja PT PLN (Persero)' },
  incoming: { title: 'Surat Masuk', subtitle: 'Pencatatan, pengarsipan, dan disposisi surat masuk organisasi' },
  dispositions: { title: 'Disposisi Surat', subtitle: 'Instruksi pimpinan dan tindak lanjut pengurus bidang' },
  outgoing: { title: 'Surat Keluar', subtitle: 'Pembuatan surat resmi, penomoran otomatis, persetujuan, dan cetak kop surat' },
  notulen: { title: 'Notulen Rapat', subtitle: 'Minutes of Meeting, pembahasan, dan dokumentasi foto kegiatan rapat' },
  agenda: { title: 'Buku Agenda & Ekspor', subtitle: 'Rekapitulasi buku agenda surat masuk & keluar serta ekspor CSV' },
  archives: { title: 'Arsip Berkas Penting', subtitle: 'Penyimpanan Surat Keputusan, Aturan PLN, Aturan Ketenagakerjaan & dokumen penting organisasi' },
  settings: { title: 'Profil & Kop Surat', subtitle: 'Pengaturan identitas unit DPP / DPD / DPC dan penandatangan resmi' },
  users: { title: 'Manajemen Pengguna', subtitle: 'Kelola akun pengurus, pimpinan, dan hak akses sistem' },
  audit: { title: 'Log Aktivitas', subtitle: 'Jejak audit login dan perubahan dokumen persuratan' },
  account: { title: 'Akun & Kata Sandi', subtitle: 'Informasi profil pengguna dan pembaruan kata sandi' },
};

const ARCHIVE_CATEGORIES = [
  'Surat Keputusan (SK)',
  'Aturan PLN (Perdir / Edaran)',
  'Aturan Ketenagakerjaan (UU / PP / Permenaker)',
  'PKB & Peraturan Organisasi (AD/ART)',
  'Perjanjian / MoU / Bipartit',
  'Dokumen Lainnya',
];
const CATEGORIES = ['Umum', 'Organisasi', 'Hubungan Industrial', 'Advokasi', 'Kesejahteraan', 'Undangan', 'Keuangan'];
const PRIORITIES = ['Biasa', 'Penting', 'Segera', 'Rahasia'];
const CLASSIFICATIONS = [
  { code: 'UMM', label: 'UMM — Umum' },
  { code: 'UND', label: 'UND — Undangan' },
  { code: 'AUD', label: 'AUD — Audiensi / Bipartit' },
  { code: 'TGS', label: 'TGS — Surat Tugas' },
  { code: 'EDR', label: 'EDR — Surat Edaran' },
  { code: 'ADV', label: 'ADV — Advokasi / Kuasa' },
  { code: 'SKP', label: 'SKP — Pernyataan Sikap / SK' },
];
const BIDANG_LIST = [
  'Kesekretariatan',
  'Advokasi & Hukum',
  'Hubungan Industrial & PKB',
  'Organisasi & Kaderisasi',
  'Kesejahteraan & K3',
  'Keuangan & Bendahara',
  'Komunikasi & Humas',
];

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateId(dateStr) {
  if (!dateStr) return '-';
  const parts = String(dateStr).slice(0, 10).split('-');
  if (parts.length !== 3) return dateStr;
  const months = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
  ];
  const m = Number(parts[1]) - 1;
  return `${Number(parts[2])} ${months[m] || parts[1]} ${parts[0]}`;
}

function badgePriority(p) {
  const key = (p || 'Biasa').toLowerCase();
  return `<span class="badge badge-${escapeHtml(key)}">${escapeHtml(p)}</span>`;
}

function badgeStatus(s) {
  const norm = (s || '').toLowerCase();
  let cls = 'draft';
  if (norm.includes('diterima') || norm.includes('belum')) cls = 'diterima';
  else if (norm.includes('disposisi') || norm.includes('menunggu')) cls = 'menunggu';
  else if (norm.includes('proses') || norm.includes('disetujui')) cls = 'disetujui';
  else if (norm.includes('selesai') || norm.includes('terkirim')) cls = 'terkirim';
  else if (norm.includes('arsip')) cls = 'diarsipkan';
  return `<span class="badge badge-${cls}">${escapeHtml(s)}</span>`;
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3600);
}

async function api(path, options = {}) {
  return apiRequest(path, {
    ...options,
    onUnauthorized: () => {
      state.user = null;
      showLoginScreen();
    },
  });
}

/* Modal Helpers */
function openModal(title, htmlContent, { wide = false } = {}) {
  const overlay = document.getElementById('modal-overlay');
  const dialog = document.getElementById('modal-dialog');
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = htmlContent;
  dialog.classList.toggle('wide', wide);
  overlay.classList.remove('hidden');
}

function closeModal() {
  document.getElementById('modal-overlay').classList.add('hidden');
  document.getElementById('modal-body').innerHTML = '';
}

/* Auth & Screen Switching */
function showLoginScreen() {
  document.getElementById('app-shell').classList.add('hidden');
  document.getElementById('login-screen').classList.remove('hidden');
}

function showAppShell() {
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');
  updateUserUI();
}

function canSeeAllIncoming() {
  const u = state.user;
  if (!u) return false;
  if (u.role === 'super_admin' || u.role === 'pimpinan' || u.role === 'admin') return true;
  const uname = String(u.username || '').toLowerCase();
  const jab = String(u.jabatan || '').toLowerCase();
  return uname.startsWith('sekretariat_') || /\bsekretariat\b/.test(jab);
}

function updateUserUI() {
  if (!state.user) return;
  const initials = state.user.full_name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] || '')
    .join('')
    .toUpperCase();

  document.getElementById('user-avatar').textContent = initials || 'SP';
  document.getElementById('user-fullname').textContent = state.user.full_name;
  document.getElementById('user-jabatan').textContent = `${state.user.jabatan} • ${state.user.unit_code || ''}`;
  if (state.org) {
    document.getElementById('sidebar-unit').textContent = `${state.org.short_label || state.org.unit_code} SP PLN`;
  }

  document.querySelectorAll('.admin-only').forEach((el) => {
    el.classList.toggle('hidden', state.user.role !== 'admin' && state.user.role !== 'super_admin');
  });
}

async function renderVerifyPage() {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('token') || '';
  document.getElementById('app-shell').classList.add('hidden');
  const loginScreen = document.getElementById('login-screen');
  loginScreen.classList.remove('hidden');

  let contentHtml = '';
  if (!token) {
    contentHtml = '<div class="alert alert-danger">Kode verifikasi tidak ditemukan pada tautan.</div>';
  } else {
    try {
      const data = await apiRequest(`/api/verify?token=${encodeURIComponent(token)}`);
      const webAddr = data.verify_url || window.location.href;
      contentHtml = `
        <div class="alert alert-info" style="background:#f0fdf4;border-color:#86efac;color:#14532d;">
          <strong>✓ TANDA TANGAN DIGITAL TERVERIFIKASI SAH</strong><br />
          Dokumen resmi Serikat Pekerja PT PLN (Persero) ini tercatat dan disahkan dalam sistem AMS SP PLN.
        </div>
        <div class="detail-grid" style="margin-top:12px;">
          <div class="detail-item"><label>Jabatan Pengirim Surat</label><div><strong>${escapeHtml(data.jabatan_pengirim || data.signer_title || '-')}</strong></div></div>
          <div class="detail-item"><label>Nama Penandatangan</label><div><strong>${escapeHtml(data.signer_name || '-')}</strong></div></div>
          <div class="detail-item"><label>Nomor Surat</label><div><strong>${escapeHtml(data.doc_no || '-')}</strong></div></div>
          <div class="detail-item"><label>Alamat Web Surat</label><div><a href="${escapeHtml(webAddr)}" style="word-break:break-all;color:#0369a1;">${escapeHtml(webAddr)}</a></div></div>
          <div class="detail-item"><label>Unit Penerbit</label><div>${escapeHtml(data.unit_pengirim || '-')}</div></div>
          <div class="detail-item"><label>Jenis &amp; Tanggal Dokumen</label><div>${escapeHtml(data.doc_type)} • ${escapeHtml(formatDateId(data.doc_date))}</div></div>
          <div class="detail-item"><label>Tujuan Surat</label><div>${escapeHtml(data.recipient || '-')}</div></div>
          <div class="detail-item"><label>Status &amp; Token</label><div>${badgeStatus(data.status)} <span class="muted-text" style="margin-left:6px;">${escapeHtml(data.token)}</span></div></div>
        </div>
        <div class="form-group" style="margin-top:10px;">
          <label>Perihal / Agenda</label>
          <div><strong>${escapeHtml(data.subject)}</strong></div>
        </div>
        ${data.approved_at ? `<div class="muted-text">Disetujui &amp; diterbitkan pada: ${escapeHtml(new Date(data.approved_at).toLocaleString('id-ID'))}</div>` : ''}
      `;
    } catch (err) {
      contentHtml = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
    }
  }

  loginScreen.innerHTML = `
    <div class="card" style="max-width:680px;width:100%;padding:28px;">
      <div style="display:flex;align-items:center;gap:14px;margin-bottom:18px;border-bottom:1px solid #e2e8f0;padding-bottom:14px;">
        <svg viewBox="0 0 64 64" width="46" height="46" fill="none">
          <rect width="64" height="64" rx="12" fill="#F4B400" />
          <path d="M35 8L16 35h13l-3 21 22-28H34l1-20z" fill="#0A2540" />
        </svg>
        <div>
          <h2 style="margin:0;color:var(--pln-navy);font-size:18px;">Verifikasi TTD Digital — SP PLN</h2>
          <div class="muted-text">Serikat Pekerja PT PLN (Persero)</div>
        </div>
      </div>
      ${contentHtml}
      <div style="margin-top:18px;">
        <a href="/" class="btn btn-primary btn-sm">Kembali ke Halaman Login Aplikasi</a>
      </div>
    </div>
  `;
}

async function bootstrap() {
  if (window.location.pathname === '/verify') {
    await renderVerifyPage();
    return;
  }
  try {
    const me = await api('/api/auth/me');
    state.user = me.user;
    state.org = me.org;
    state.units = me.units || [];
    await loadSharedLists();
    showAppShell();
    startLiveSyncPolling();
    navigate('dashboard');
  } catch {
    showLoginScreen();
  }
}

async function loadSharedLists() {
  try {
    const [tplRes, dirRes] = await Promise.all([
      api('/api/templates'),
      api('/api/users/directory'),
    ]);
    state.templates = tplRes.items || [];
    state.directory = dirRes.items || [];
    if (Array.isArray(dirRes.units)) {
      state.units = dirRes.units;
    }
  } catch {
    // non-fatal
  }
}

function updateNavBadges(stats) {
  if (!stats) return;
  const dispBadge = document.getElementById('nav-disp-badge');
  if (dispBadge) {
    if (stats.pendingDispositions > 0) {
      dispBadge.textContent = stats.pendingDispositions;
      dispBadge.classList.remove('hidden');
    } else {
      dispBadge.classList.add('hidden');
    }
  }
  const incBadge = document.getElementById('nav-incoming-badge');
  if (incBadge) {
    if (stats.unreadIncomingDigital > 0) {
      incBadge.textContent = stats.unreadIncomingDigital;
      incBadge.classList.remove('hidden');
    } else {
      incBadge.classList.add('hidden');
    }
  }
  const outBadge = document.getElementById('nav-outgoing-badge');
  if (outBadge) {
    if (state.user?.role === 'pimpinan' && stats.waitingApproval > 0) {
      outBadge.textContent = stats.waitingApproval;
      outBadge.classList.remove('hidden');
    } else {
      outBadge.classList.add('hidden');
    }
  }
}

function stopLiveSyncPolling() {
  if (state._syncTimer) {
    clearInterval(state._syncTimer);
    state._syncTimer = null;
  }
  state._lastUnreadDigital = null;
}

function startLiveSyncPolling() {
  stopLiveSyncPolling();
  const poll = async () => {
    if (!state.user) return;
    try {
      const data = await api('/api/dashboard');
      const s = data.stats;
      updateNavBadges(s);
      if (state._lastUnreadDigital !== null && s.unreadIncomingDigital > state._lastUnreadDigital) {
        showToast('Surat digital baru masuk dari internal organisasi!', 'info');
        const modalOpen = !document.getElementById('modal-overlay')?.classList.contains('hidden');
        const hasEditor = Boolean(document.getElementById('outgoing-form') || document.getElementById('notulen-form'));
        if (!modalOpen && !hasEditor && (state.route === 'incoming' || state.route === 'dashboard')) {
          navigate(state.route);
        }
      }
      state._lastUnreadDigital = s.unreadIncomingDigital;
    } catch {
      // ignore transient network errors
    }
  };
  poll();
  state._syncTimer = setInterval(poll, 8000);
}

async function navigate(route) {
  if (route === 'users' && state.user?.role !== 'admin' && state.user?.role !== 'super_admin') {
    route = 'dashboard';
  }
  state.route = route;

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.route === route);
  });
  document.getElementById('sidebar').classList.remove('open');

  const meta = ROUTE_META[route] || ROUTE_META.dashboard;
  document.getElementById('page-title').textContent = meta.title;
  document.getElementById('page-subtitle').textContent = meta.subtitle;

  const content = document.getElementById('page-content');
  content.innerHTML = '<div class="card"><div class="empty-state">Memuat data...</div></div>';

  try {
    switch (route) {
      case 'dashboard': await renderDashboard(content); break;
      case 'incoming': await renderIncoming(content); break;
      case 'dispositions': await renderDispositions(content); break;
      case 'outgoing': await renderOutgoing(content); break;
      case 'notulen': await renderNotulen(content); break;
      case 'agenda': renderAgenda(content); break;
      case 'archives': await renderArchives(content); break;
      case 'settings': await renderSettings(content); break;
      case 'users': await renderUsers(content); break;
      case 'audit': await renderAudit(content); break;
      case 'account': renderAccount(content); break;
      default: await renderDashboard(content);
    }
  } catch (err) {
    content.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
  }
}

/* ==================== DASHBOARD ==================== */
async function renderDashboard(container) {
  const data = await api('/api/dashboard');
  const s = data.stats;
  updateNavBadges(s);
  state._lastUnreadDigital = s.unreadIncomingDigital || 0;

  container.innerHTML = `
    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-label">Total Surat Masuk</div>
        <div class="stat-value">${s.totalIncoming}</div>
        <div class="stat-hint">${canSeeAllIncoming()
          ? `${s.incomingMonth} bulan ini${s.unreadIncomingDigital > 0 ? ` • <strong>${s.unreadIncomingDigital} surat digital baru</strong>` : ''}`
          : 'Surat masuk hasil disposisi Ketua kepada Anda'}</div>
      </div>
      <div class="stat-card cyan">
        <div class="stat-label">Total Surat Keluar</div>
        <div class="stat-value">${s.totalOutgoing}</div>
        <div class="stat-hint">${s.outgoingMonth} surat dibuat bulan ini</div>
      </div>
      <div class="stat-card gold">
        <div class="stat-label">Disposisi Aktif</div>
        <div class="stat-value">${s.pendingDispositions}</div>
        <div class="stat-hint">${s.myPendingDispositions} ditujukan kepada Anda</div>
      </div>
      <div class="stat-card green">
        <div class="stat-label">Menunggu Persetujuan Ketua</div>
        <div class="stat-value">${s.waitingApproval}</div>
        <div class="stat-hint">Harus disetujui Ketua ${escapeHtml(state.user?.unit_code || '')} untuk terbit</div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Surat Masuk Terbaru</h3>
          <button class="btn btn-secondary btn-sm" data-goto="incoming">Lihat Semua</button>
        </div>
        ${data.recentIncoming.length === 0 ? '<div class="empty-state">Belum ada surat masuk.</div>' : `
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Agenda / Tgl</th><th>Pengirim & Perihal</th><th>Status</th></tr>
              </thead>
              <tbody>
                ${data.recentIncoming.map((r) => `
                  <tr>
                    <td><strong>${escapeHtml(r.agenda_no)}</strong><br><span class="muted-text">${escapeHtml(formatDateId(r.received_date))}</span></td>
                    <td><strong>${escapeHtml(r.subject)}</strong><br><span class="muted-text">${escapeHtml(r.sender)}</span></td>
                    <td>${badgePriority(r.priority)}<br>${badgeStatus(r.status)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Surat Keluar Terbaru</h3>
          <button class="btn btn-secondary btn-sm" data-goto="outgoing">Lihat Semua</button>
        </div>
        ${data.recentOutgoing.length === 0 ? '<div class="empty-state">Belum ada surat keluar.</div>' : `
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Nomor Surat</th><th>Tujuan & Perihal</th><th>Status</th></tr>
              </thead>
              <tbody>
                ${data.recentOutgoing.map((r) => `
                  <tr>
                    <td><strong>${escapeHtml(r.letter_no)}</strong><br><span class="muted-text">${escapeHtml(formatDateId(r.letter_date))}</span></td>
                    <td><strong>${escapeHtml(r.subject)}</strong><br><span class="muted-text">${escapeHtml(r.recipient)}</span></td>
                    <td>${badgePriority(r.priority)}<br>${badgeStatus(r.status)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h3 class="card-title">Disposisi Menunggu Tindak Lanjut</h3>
        <button class="btn btn-secondary btn-sm" data-goto="dispositions">Kelola Disposisi</button>
      </div>
      ${data.pendingDispositions.length === 0 ? '<div class="empty-state">Semua disposisi telah selesai ditindaklanjuti.</div>' : `
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Agenda</th><th>Perihal Surat</th><th>Tujuan Bidang / PIC</th><th>Instruksi</th><th>Batas Waktu</th><th>Status</th></tr>
            </thead>
            <tbody>
              ${data.pendingDispositions.map((d) => `
                <tr>
                  <td><strong>${escapeHtml(d.agenda_no)}</strong></td>
                  <td>${escapeHtml(d.subject)}<br><span class="muted-text">${escapeHtml(d.sender)}</span></td>
                  <td><strong>${escapeHtml(d.target_bidang)}</strong><br><span class="muted-text">${escapeHtml(d.to_user_name || '-')}</span></td>
                  <td>${escapeHtml(d.instruction)}</td>
                  <td>${d.due_date ? escapeHtml(formatDateId(d.due_date)) : '-'}</td>
                  <td>${badgeStatus(d.status)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;

  container.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.goto));
  });
}

/* ==================== SURAT MASUK ==================== */
async function renderIncoming(container) {
  const f = state.filters.incoming;
  const params = new URLSearchParams();
  if (f.q) params.set('q', f.q);
  if (f.status) params.set('status', f.status);
  if (f.priority) params.set('priority', f.priority);

  const res = await api(`/api/incoming?${params.toString()}`);
  const items = res.items || [];

  const canDirectIncoming = canSeeAllIncoming();
  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">Daftar Surat Masuk (${items.length})</h3>
        <div class="table-actions">
          <a class="btn btn-secondary btn-sm" href="/api/incoming/export?${params.toString()}" target="_blank">Ekspor CSV</a>
          ${canDirectIncoming ? '<button id="btn-new-incoming" class="btn btn-primary btn-sm">+ Catat Surat Masuk</button>' : ''}
        </div>
      </div>

      <div class="toolbar">
        <input id="sm-search" class="search-input" type="search" placeholder="Cari nomor agenda, nomor surat, pengirim, perihal..." value="${escapeHtml(f.q)}" />
        <select id="sm-status">
          <option value="">Semua Status</option>
          ${['Diterima', 'Didisposisikan', 'Diproses', 'Selesai', 'Diarsipkan'].map((s) =>
            `<option value="${s}" ${f.status === s ? 'selected' : ''}>${s}</option>`
          ).join('')}
        </select>
        <select id="sm-priority">
          <option value="">Semua Sifat</option>
          ${PRIORITIES.map((p) => `<option value="${p}" ${f.priority === p ? 'selected' : ''}>${p}</option>`).join('')}
        </select>
        <button id="sm-apply" class="btn btn-secondary btn-sm">Terapkan Filter</button>
      </div>

      ${items.length === 0 ? `<div class="empty-state">${canDirectIncoming ? 'Tidak ada surat masuk sesuai filter.' : 'Belum ada surat masuk yang didisposisikan kepada Anda oleh Ketua.'}</div>` : `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>No. Agenda</th>
                <th>No. & Tgl Surat Asal</th>
                <th>Pengirim</th>
                <th>Perihal</th>
                <th>Sifat & Status</th>
                <th>Lampiran</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              ${items.map((r) => `
                <tr>
                  <td>
                    <strong>${escapeHtml(r.agenda_no)}</strong>
                    ${r.source_outgoing_id && r.is_read === 0 ? '<span class="badge badge-unread-new" style="margin-left:4px;">Baru</span>' : ''}
                    <br><span class="muted-text">Diterima: ${escapeHtml(formatDateId(r.received_date))}</span>
                  </td>
                  <td>${escapeHtml(r.letter_no)}<br><span class="muted-text">${escapeHtml(formatDateId(r.letter_date))}</span></td>
                  <td>
                    ${escapeHtml(r.sender)}
                    ${r.source_outgoing_id ? `<br><span class="badge badge-digital-sync">Surat Digital (${escapeHtml(r.source_unit_code || 'Internal')})</span>` : ''}
                  </td>
                  <td><strong>${escapeHtml(r.subject)}</strong><br><span class="muted-text">${escapeHtml(r.category)} • ${r.disposition_count} disposisi</span></td>
                  <td>${badgePriority(r.priority)}<br>${badgeStatus(r.status)}</td>
                  <td>${r.file_id ? `<a href="/api/files/${r.file_id}" target="_blank" class="btn btn-secondary btn-sm">Berkas</a>` : '<span class="muted-text">-</span>'}</td>
                  <td>
                    <div class="table-actions">
                      ${r.source_outgoing_id ? `<button class="btn btn-success btn-sm" data-action="digital" data-id="${r.id}">Baca Surat Digital</button>` : ''}
                      <button class="btn btn-primary btn-sm" data-action="detail" data-id="${r.id}">Detail & Disposisi</button>
                      ${!r.source_outgoing_id && canDirectIncoming ? `<button class="btn btn-secondary btn-sm" data-action="edit" data-id="${r.id}">Edit</button>` : ''}
                      ${state.user.role === 'super_admin' ? `<button class="btn btn-danger btn-sm" data-action="delete" data-id="${r.id}">Hapus</button>` : ''}
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;

  document.getElementById('btn-new-incoming')?.addEventListener('click', () => openIncomingFormModal());
  const applyFilter = () => {
    state.filters.incoming.q = document.getElementById('sm-search').value.trim();
    state.filters.incoming.status = document.getElementById('sm-status').value;
    state.filters.incoming.priority = document.getElementById('sm-priority').value;
    renderIncoming(container);
  };
  document.getElementById('sm-apply').addEventListener('click', applyFilter);
  document.getElementById('sm-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') applyFilter();
  });

  container.querySelectorAll('[data-action]').forEach((btn) => {
    const id = Number(btn.dataset.id);
    const act = btn.dataset.action;
    btn.addEventListener('click', async () => {
      if (act === 'detail') await openIncomingDetailModal(id);
      else if (act === 'digital') {
        const detail = await api(`/api/incoming/${id}`);
        if (detail.digital_letter) {
          openDigitalIncomingLetterModal(detail.digital_letter, detail.sender_org || state.org);
          renderIncoming(container);
        } else {
          await openIncomingDetailModal(id);
        }
      } else if (act === 'edit') {
        const detail = await api(`/api/incoming/${id}`);
        openIncomingFormModal(detail.item);
      } else if (act === 'delete') {
        if (!confirm('Hapus surat masuk beserta seluruh disposisinya?')) return;
        await api(`/api/incoming/${id}`, { method: 'DELETE' });
        showToast('Surat masuk dihapus.', 'success');
        renderIncoming(container);
      }
    });
  });
}

function openIncomingFormModal(item = null) {
  const isEdit = Boolean(item);
  const today = new Date().toISOString().slice(0, 10);

  openModal(isEdit ? `Edit Surat Masuk (${item.agenda_no})` : 'Catat Surat Masuk Baru', `
    <form id="incoming-form">
      <div class="form-grid-2">
        <div class="form-group">
          <label>Nomor Surat Asal *</label>
          <input name="letter_no" required value="${escapeHtml(item?.letter_no || '')}" placeholder="Mis. 0412/HC.01/DIR/2026" />
        </div>
        <div class="form-group">
          <label>Pengirim / Instansi *</label>
          <input name="sender" required value="${escapeHtml(item?.sender || '')}" placeholder="Nama instansi atau unit pengirim" />
        </div>
      </div>

      <div class="form-grid-3">
        <div class="form-group">
          <label>Tanggal Surat *</label>
          <input name="letter_date" type="date" required value="${escapeHtml(item?.letter_date || today)}" />
        </div>
        <div class="form-group">
          <label>Tanggal Diterima *</label>
          <input name="received_date" type="date" required value="${escapeHtml(item?.received_date || today)}" />
        </div>
        <div class="form-group">
          <label>Sifat Surat</label>
          <select name="priority">
            ${PRIORITIES.map((p) => `<option value="${p}" ${item?.priority === p ? 'selected' : ''}>${p}</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="form-grid-2">
        <div class="form-group">
          <label>Perihal *</label>
          <input name="subject" required value="${escapeHtml(item?.subject || '')}" placeholder="Ringkasan pokok surat" />
        </div>
        <div class="form-group">
          <label>Kategori</label>
          <select name="category">
            ${CATEGORIES.map((c) => `<option value="${c}" ${item?.category === c ? 'selected' : ''}>${c}</option>`).join('')}
          </select>
        </div>
      </div>

      ${isEdit ? `
        <div class="form-group">
          <label>Status Surat</label>
          <select name="status">
            ${['Diterima', 'Didisposisikan', 'Diproses', 'Selesai', 'Diarsipkan'].map((s) =>
              `<option value="${s}" ${item.status === s ? 'selected' : ''}>${s}</option>`
            ).join('')}
          </select>
        </div>
      ` : ''}

      <div class="form-group">
        <label>Ringkasan / Catatan Isi Surat</label>
        <textarea name="summary" rows="3" placeholder="Ringkasan singkat isi surat...">${escapeHtml(item?.summary || '')}</textarea>
      </div>

      <div class="form-group">
        <label>Scan / File Lampiran (PDF, PNG, JPG, DOC/DOCX maks. 10 MB)</label>
        <input name="attachment" type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx" />
        ${item?.file_name ? `<small class="muted-text">File saat ini: ${escapeHtml(item.file_name)} (biarkan kosong jika tidak diganti)</small>` : ''}
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="modal-cancel">Batal</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'Simpan Perubahan' : 'Simpan Surat Masuk'}</button>
      </div>
    </form>
  `);

  document.getElementById('modal-cancel').addEventListener('click', closeModal);
  document.getElementById('incoming-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const formData = new FormData(e.target);
    if (!formData.get('attachment') || formData.get('attachment').size === 0) {
      formData.delete('attachment');
    }
    try {
      await api(isEdit ? `/api/incoming/${item.id}` : '/api/incoming', {
        method: isEdit ? 'PUT' : 'POST',
        body: formData,
        isMultipart: true,
      });
      closeModal();
      showToast(isEdit ? 'Surat masuk diperbarui.' : 'Surat masuk berhasil dicatat.', 'success');
      navigate(state.route === 'dashboard' ? 'incoming' : state.route);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function openDigitalIncomingLetterModal(letter, senderOrg) {
  const activeOrg = senderOrg || state.org || {};
  openModal(`Surat Digital Masuk — ${letter.letter_no}`, `
    <div class="sign-control-bar">
      <div class="sign-control-group">
        <span class="badge badge-digital-sync">Diterima Secara Digital (Sinkron)</span>
        <span>Dari: <strong>${escapeHtml(activeOrg.short_label || letter.unit_code)}</strong></span>
        ${badgeStatus(letter.status)}
      </div>
      <div class="table-actions">
        ${letter.file_id ? `<a href="/api/files/${letter.file_id}" target="_blank" class="btn btn-secondary btn-sm">Lampiran (${escapeHtml(letter.file_name || 'Berkas')})</a>` : ''}
        <button type="button" id="btn-digital-in-print" class="btn btn-primary btn-sm">Cetak / Simpan PDF (A4)</button>
      </div>
    </div>
    <div id="digital-in-letter-container">${buildOfficialLetterHtml(letter, activeOrg)}</div>
  `, { wide: true });

  document.getElementById('btn-digital-in-print').addEventListener('click', () => {
    document.getElementById('print-sheet-root').innerHTML = buildOfficialLetterHtml(letter, activeOrg);
    window.print();
  });
}

async function openIncomingDetailModal(id) {
  const { item, dispositions, digital_letter: digitalLetter, sender_org: senderOrg } = await api(`/api/incoming/${id}`);
  const canCreateDisp = state.user.role === 'pimpinan' || state.user.role === 'admin' || state.user.role === 'super_admin';
  const unitUsers = state.directory.filter((u) => u.unit_code === item.unit_code && u.id !== state.user.id);

  openModal(`Detail Surat Masuk — ${item.agenda_no}`, `
    ${digitalLetter ? `
      <div class="alert alert-info" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
        <div>
          <strong>Surat Digital Terverifikasi</strong> dari <strong>${escapeHtml(senderOrg?.short_label || item.source_unit_code)}</strong>
        </div>
        <button type="button" id="btn-open-digital-letter" class="btn btn-primary btn-sm">Baca &amp; Cetak Surat Digital (A4)</button>
      </div>
    ` : ''}
    <div class="detail-grid">
      <div class="detail-item"><label>No. Agenda</label><div>${escapeHtml(item.agenda_no)}</div></div>
      <div class="detail-item"><label>Nomor Surat Asal</label><div>${escapeHtml(item.letter_no)}</div></div>
      <div class="detail-item"><label>Tanggal Surat</label><div>${escapeHtml(formatDateId(item.letter_date))}</div></div>
      <div class="detail-item"><label>Tanggal Diterima</label><div>${escapeHtml(formatDateId(item.received_date))}</div></div>
      <div class="detail-item"><label>Pengirim</label><div>${escapeHtml(item.sender)}</div></div>
      <div class="detail-item"><label>Kategori / Sifat / Status</label><div>${escapeHtml(item.category)} • ${badgePriority(item.priority)} ${badgeStatus(item.status)}</div></div>
    </div>

    <div class="form-group">
      <label>Perihal</label>
      <div><strong>${escapeHtml(item.subject)}</strong></div>
    </div>

    <div class="form-group">
      <label>Ringkasan Isi</label>
      <div style="white-space:pre-wrap;background:#f8fafc;padding:10px;border-radius:8px;border:1px solid #e2e8f0;">${escapeHtml(item.summary || '-')}</div>
    </div>

    <div class="form-group">
      <label>Lampiran Digital</label>
      <div>${item.file_id ? `<a href="/api/files/${item.file_id}" target="_blank" class="btn btn-secondary btn-sm">Buka / Unduh ${escapeHtml(item.file_name)}</a>` : '<span class="muted-text">Tidak ada lampiran.</span>'}</div>
    </div>

    <hr style="border:none;border-top:1px solid #e2e8f0;margin:18px 0;" />

    <h4 style="margin:0 0 10px;color:var(--pln-navy);">Riwayat Disposisi (${dispositions.length})</h4>
    ${dispositions.length === 0 ? '<p class="muted-text">Belum ada disposisi untuk surat ini.</p>' : `
      <div class="table-wrap" style="margin-bottom:16px;">
        <table>
          <thead><tr><th>Dari</th><th>Kepada Bidang / PIC</th><th>Instruksi</th><th>Status & Catatan</th></tr></thead>
          <tbody>
            ${dispositions.map((d) => `
              <tr>
                <td>${escapeHtml(d.from_user_name || '-')}</td>
                <td><strong>${escapeHtml(d.target_bidang)}</strong><br><span class="muted-text">${escapeHtml(d.to_user_name || 'Umum Bidang')}</span></td>
                <td>${escapeHtml(d.instruction)}<br><span class="muted-text">Batas: ${d.due_date ? escapeHtml(formatDateId(d.due_date)) : '-'}</span></td>
                <td>${badgeStatus(d.status)}<br><span class="muted-text">${escapeHtml(d.notes || '')}</span></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `}

    ${canCreateDisp ? `
      <form id="disp-create-form" style="background:#f8fafc;padding:14px;border-radius:10px;border:1px solid #dbe3ec;">
        <h4 style="margin:0 0 12px;color:var(--pln-navy);">Buat Disposisi Baru</h4>
        <div class="form-grid-3">
          <div class="form-group">
            <label>Bidang Tujuan *</label>
            <select name="target_bidang" required>
              ${BIDANG_LIST.map((b) => `<option value="${b}">${b}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label>User Penerima Disposisi *</label>
            <select name="to_user_id" required>
              <option value="">-- Pilih User Tujuan Disposisi --</option>
              ${unitUsers.map((u) => `<option value="${u.id}">${escapeHtml(u.full_name)} — ${escapeHtml(u.jabatan)}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label>Batas Waktu</label>
            <input name="due_date" type="date" />
          </div>
        </div>
        <div class="form-group">
          <label>Instruksi Disposisi *</label>
          <textarea name="instruction" rows="2" required placeholder="Mis. Mohon pelajari dan siapkan tanggapan organisasi..."></textarea>
        </div>
        <button type="submit" class="btn btn-primary btn-sm">Kirim Disposisi</button>
      </form>
    ` : ''}
  `, { wide: true });

  const form = document.getElementById('disp-create-form');
  const openDigitalBtn = document.getElementById('btn-open-digital-letter');
  if (openDigitalBtn && digitalLetter) {
    openDigitalBtn.addEventListener('click', () => openDigitalIncomingLetterModal(digitalLetter, senderOrg));
  }
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      try {
        await api('/api/dispositions', {
          method: 'POST',
          body: {
            incoming_id: id,
            target_bidang: fd.get('target_bidang'),
            to_user_id: fd.get('to_user_id') || null,
            due_date: fd.get('due_date'),
            instruction: fd.get('instruction'),
          },
        });
        showToast('Disposisi berhasil dikirim.', 'success');
        await openIncomingDetailModal(id);
        if (state.route === 'incoming') renderIncoming(document.getElementById('page-content'));
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }
}

/* ==================== DISPOSISI ==================== */
async function renderDispositions(container) {
  const f = state.filters.dispositions;
  const params = new URLSearchParams();
  if (f.mine === '1') params.set('mine', '1');
  if (f.status) params.set('status', f.status);

  const res = await api(`/api/dispositions?${params.toString()}`);
  const items = res.items || [];

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">Daftar Disposisi Surat (${items.length})</h3>
      </div>

      <div class="toolbar">
        <select id="disp-mine">
          <option value="0" ${f.mine === '0' ? 'selected' : ''}>Semua Disposisi</option>
          <option value="1" ${f.mine === '1' ? 'selected' : ''}>Ditujukan Kepada Saya</option>
        </select>
        <select id="disp-status">
          <option value="">Semua Status</option>
          ${['Belum Diproses', 'Sedang Diproses', 'Selesai'].map((s) =>
            `<option value="${s}" ${f.status === s ? 'selected' : ''}>${s}</option>`
          ).join('')}
        </select>
        <button id="disp-apply" class="btn btn-secondary btn-sm">Filter</button>
      </div>

      ${items.length === 0 ? '<div class="empty-state">Tidak ada disposisi surat.</div>' : `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Surat Masuk</th>
                <th>Pemberi Disposisi</th>
                <th>Tujuan Bidang / PIC</th>
                <th>Instruksi & Batas</th>
                <th>Status</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              ${items.map((d) => {
                const canUpdate = state.user.role !== 'pengurus' || d.to_user_id === state.user.id;
                return `
                  <tr>
                    <td><strong>${escapeHtml(d.agenda_no)}</strong><br>${escapeHtml(d.subject)}<br><span class="muted-text">${escapeHtml(d.sender)}</span></td>
                    <td>${escapeHtml(d.from_user_name || '-')}</td>
                    <td><strong>${escapeHtml(d.target_bidang)}</strong><br><span class="muted-text">${escapeHtml(d.to_user_name || '-')}</span></td>
                    <td>${escapeHtml(d.instruction)}<br><span class="muted-text">Batas: ${d.due_date ? escapeHtml(formatDateId(d.due_date)) : '-'}</span></td>
                    <td>${badgeStatus(d.status)}<br><span class="muted-text">${escapeHtml(d.notes || '')}</span></td>
                    <td>
                      <div class="table-actions">
                        <button class="btn btn-secondary btn-sm" data-view-incoming="${d.incoming_id}">Lihat Surat</button>
                        ${canUpdate ? `<button class="btn btn-primary btn-sm" data-update-disp="${d.id}">Update Status</button>` : ''}
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;

  document.getElementById('disp-apply').addEventListener('click', () => {
    state.filters.dispositions.mine = document.getElementById('disp-mine').value;
    state.filters.dispositions.status = document.getElementById('disp-status').value;
    renderDispositions(container);
  });

  container.querySelectorAll('[data-view-incoming]').forEach((btn) => {
    btn.addEventListener('click', () => openIncomingDetailModal(Number(btn.dataset.viewIncoming)));
  });

  container.querySelectorAll('[data-update-disp]').forEach((btn) => {
    const dispId = Number(btn.dataset.updateDisp);
    const disp = items.find((x) => x.id === dispId);
    btn.addEventListener('click', () => openUpdateDispositionModal(disp, container));
  });
}

function openUpdateDispositionModal(disp, container) {
  openModal(`Tindak Lanjut Disposisi — ${disp.agenda_no}`, `
    <form id="disp-update-form">
      <div class="alert alert-info">
        <strong>Instruksi:</strong> ${escapeHtml(disp.instruction)}
      </div>
      <div class="form-group">
        <label>Status Tindak Lanjut</label>
        <select name="status">
          ${['Belum Diproses', 'Sedang Diproses', 'Selesai'].map((s) =>
            `<option value="${s}" ${disp.status === s ? 'selected' : ''}>${s}</option>`
          ).join('')}
        </select>
      </div>
      <div class="form-group">
        <label>Catatan / Laporan Hasil Tindak Lanjut</label>
        <textarea name="notes" rows="4" placeholder="Tuliskan hasil tindak lanjut atau perkembangan...">${escapeHtml(disp.notes || '')}</textarea>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="modal-cancel">Batal</button>
        <button type="submit" class="btn btn-primary">Simpan Progress</button>
      </div>
    </form>
  `);

  document.getElementById('modal-cancel').addEventListener('click', closeModal);
  document.getElementById('disp-update-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api(`/api/dispositions/${disp.id}`, {
        method: 'PUT',
        body: { status: fd.get('status'), notes: fd.get('notes') },
      });
      closeModal();
      showToast('Status disposisi diperbarui.', 'success');
      renderDispositions(container);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

/* ==================== SURAT KELUAR ==================== */
async function renderOutgoing(container) {
  const f = state.filters.outgoing;
  const params = new URLSearchParams();
  if (f.q) params.set('q', f.q);
  if (f.status) params.set('status', f.status);
  if (f.priority) params.set('priority', f.priority);

  const res = await api(`/api/outgoing?${params.toString()}`);
  const items = res.items || [];

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">Daftar Surat Keluar (${items.length})</h3>
        <div class="table-actions">
          <a class="btn btn-secondary btn-sm" href="/api/outgoing/export?${params.toString()}" target="_blank">Ekspor CSV</a>
          <button id="btn-new-outgoing" class="btn btn-primary btn-sm">+ Buat Surat Keluar</button>
        </div>
      </div>

      <div class="toolbar">
        <input id="sk-search" class="search-input" type="search" placeholder="Cari nomor surat, tujuan, perihal..." value="${escapeHtml(f.q)}" />
        <select id="sk-status">
          <option value="">Semua Status</option>
          ${['Draft', 'Menunggu Persetujuan', 'Disetujui', 'Terkirim', 'Diarsipkan'].map((s) =>
            `<option value="${s}" ${f.status === s ? 'selected' : ''}>${s}</option>`
          ).join('')}
        </select>
        <select id="sk-priority">
          <option value="">Semua Sifat</option>
          ${PRIORITIES.map((p) => `<option value="${p}" ${f.priority === p ? 'selected' : ''}>${p}</option>`).join('')}
        </select>
        <button id="sk-apply" class="btn btn-secondary btn-sm">Terapkan Filter</button>
      </div>

      ${items.length === 0 ? '<div class="empty-state">Tidak ada surat keluar sesuai filter.</div>' : `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Nomor & Agenda</th>
                <th>Tanggal</th>
                <th>Tujuan</th>
                <th>Perihal</th>
                <th>Status & Sifat</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              ${items.map((r) => {
                const isApproved = ['Disetujui', 'Terkirim', 'Diarsipkan'].includes(r.status);
                const canDelete = isApproved
                  ? state.user.role === 'super_admin'
                  : (state.user.role === 'admin' || state.user.role === 'pimpinan' || state.user.role === 'super_admin');
                return `
                <tr>
                  <td><strong>${escapeHtml(r.letter_no)}</strong><br><span class="muted-text">${escapeHtml(r.agenda_no)}${state.user.role === 'super_admin' ? ` • ${escapeHtml(r.unit_code)}` : ''}</span></td>
                  <td>${escapeHtml(formatDateId(r.letter_date))}</td>
                  <td>
                    ${escapeHtml(r.recipient)}
                    ${r.recipient_type === 'internal' ? '<br><span class="badge badge-digital-sync">Internal (Sinkron ke Ketua Tujuan)</span>' : ''}
                  </td>
                  <td><strong>${escapeHtml(r.subject)}</strong><br><span class="muted-text">${escapeHtml(r.category)}</span></td>
                  <td>${badgeStatus(r.status)}<br>${badgePriority(r.priority)}</td>
                  <td>
                    <div class="table-actions">
                      <button class="btn btn-primary btn-sm" data-action="print" data-id="${r.id}">Preview / Cetak</button>
                      ${!isApproved ? `<button class="btn btn-secondary btn-sm" data-action="edit" data-id="${r.id}">Edit</button>` : ''}
                      ${isApproved && state.user.role === 'super_admin' ? `<button class="btn btn-secondary btn-sm" data-action="revert" data-id="${r.id}">Kembalikan ACC</button>` : ''}
                      ${r.status === 'Draft' ? `<button class="btn btn-secondary btn-sm" data-action="submit" data-id="${r.id}">Ajukan ACC</button>` : ''}
                      ${(r.status === 'Menunggu Persetujuan' || r.status === 'Draft') && state.user.role === 'pimpinan' && state.user.unit_code === r.unit_code
                        ? `<button class="btn btn-success btn-sm" data-action="approve" data-id="${r.id}">Setujui &amp; Terbitkan</button>` : ''}
                      ${r.status === 'Disetujui' && r.recipient_type !== 'internal' ? `<button class="btn btn-success btn-sm" data-action="send" data-id="${r.id}">Tandai Terkirim</button>` : ''}
                      ${canDelete ? `<button class="btn btn-danger btn-sm" data-action="delete" data-id="${r.id}">Hapus</button>` : ''}
                    </div>
                  </td>
                </tr>
              `; }).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;

  document.getElementById('btn-new-outgoing').addEventListener('click', () => openOutgoingEditor());
  const applyFilter = () => {
    state.filters.outgoing.q = document.getElementById('sk-search').value.trim();
    state.filters.outgoing.status = document.getElementById('sk-status').value;
    state.filters.outgoing.priority = document.getElementById('sk-priority').value;
    renderOutgoing(container);
  };
  document.getElementById('sk-apply').addEventListener('click', applyFilter);
  document.getElementById('sk-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') applyFilter();
  });

  container.querySelectorAll('[data-action]').forEach((btn) => {
    const id = Number(btn.dataset.id);
    const act = btn.dataset.action;
    btn.addEventListener('click', async () => {
      try {
        if (act === 'print') {
          await openOutgoingPrintModal(id);
        } else if (act === 'edit') {
          const detail = await api(`/api/outgoing/${id}`);
          openOutgoingEditor(detail.item);
        } else if (act === 'submit') {
          await api(`/api/outgoing/${id}/status`, { method: 'POST', body: { status: 'Menunggu Persetujuan' } });
          showToast('Surat diajukan untuk persetujuan.', 'success');
          renderOutgoing(container);
        } else if (act === 'approve') {
          const detail = await api(`/api/outgoing/${id}`);
          openApproveOutgoingModal(detail.item, container);
        } else if (act === 'revert') {
          if (!confirm('Kembalikan status surat ini menjadi Menunggu Persetujuan agar bisa diedit kembali?')) return;
          await api(`/api/outgoing/${id}/status`, { method: 'POST', body: { status: 'Menunggu Persetujuan' } });
          showToast('Status surat dikembalikan ke Menunggu Persetujuan.', 'success');
          renderOutgoing(container);
        } else if (act === 'send') {
          await api(`/api/outgoing/${id}/status`, { method: 'POST', body: { status: 'Terkirim' } });
          showToast('Status surat ditandai Terkirim.', 'success');
          renderOutgoing(container);
        } else if (act === 'delete') {
          if (!confirm('Hapus surat keluar ini?')) return;
          await api(`/api/outgoing/${id}`, { method: 'DELETE' });
          showToast('Surat keluar dihapus.', 'success');
          renderOutgoing(container);
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function openApproveOutgoingModal(item, container) {
  openModal(`Persetujuan Surat Keluar — ${item.letter_no}`, `
    <form id="approve-form">
      <div class="alert alert-info">
        <strong>Perihal:</strong> ${escapeHtml(item.subject)}<br />
        <strong>Tujuan:</strong> ${escapeHtml(item.recipient)}
      </div>
      <p class="muted-text" style="margin-bottom:14px;">
        Setelah surat disetujui, silakan pilih jenis tanda tangan: <strong>TTD Basah</strong> (area kosong untuk tanda tangan &amp; cap basah) atau <strong>TTD Digital</strong> (TTD &amp; cap organisasi tampil otomatis).
      </p>
      <div class="form-group">
        <label>Mode TTD</label>
        <select name="ttd_mode">
          <option value="manual" ${item.ttd_mode === 'manual' ? 'selected' : ''}>TTD Basah</option>
          <option value="digital" ${item.ttd_mode === 'digital' ? 'selected' : ''}>TTD Digital</option>
        </select>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="modal-cancel">Batal</button>
        <button type="submit" class="btn btn-success">Setujui Surat Ini</button>
      </div>
    </form>
  `);

  document.getElementById('modal-cancel').addEventListener('click', closeModal);
  document.getElementById('approve-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const mode = fd.get('ttd_mode');
    try {
      await api(`/api/outgoing/${item.id}/status`, {
        method: 'POST',
        body: {
          status: 'Disetujui',
          ttd_mode: mode,
          cap_mode: mode,
        },
      });
      closeModal();
      showToast('Surat keluar disetujui.', 'success');
      renderOutgoing(container);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

/* ==================== MS WORD RICH EDITOR + RULER ==================== */
const SAFE_HTML_TAGS = new Set([
  'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE',
  'OL', 'UL', 'LI', 'TABLE', 'TBODY', 'THEAD', 'TR', 'TD', 'TH', 'DIV', 'SPAN', 'HR',
]);
const SAFE_STYLE_PROPS = new Set([
  'font-family', 'font-size',
  'text-align', 'text-indent', 'margin-top', 'margin-bottom', 'margin-left', 'margin-right',
  'padding-left', 'line-height', 'width', 'font-weight', 'font-style', 'text-decoration',
]);

const WORD_FONT_GROUPS = [
  {
    label: 'Sans-Serif',
    fonts: [
      { name: 'Arial MT', css: "'Arial MT', Arial, Helvetica, sans-serif" },
      { name: 'Arial', css: 'Arial, Helvetica, sans-serif' },
      { name: 'Calibri', css: "Calibri, 'Segoe UI', Arial, sans-serif" },
      { name: 'Segoe UI', css: "'Segoe UI', Arial, sans-serif" },
      { name: 'Tahoma', css: 'Tahoma, Geneva, sans-serif' },
      { name: 'Verdana', css: 'Verdana, Geneva, sans-serif' },
      { name: 'Trebuchet MS', css: "'Trebuchet MS', Helvetica, sans-serif" },
      { name: 'Century Gothic', css: "'Century Gothic', Arial, sans-serif" },
      { name: 'Helvetica', css: 'Helvetica, Arial, sans-serif' },
    ],
  },
  {
    label: 'Serif',
    fonts: [
      { name: 'Times New Roman', css: "'Times New Roman', Times, serif" },
      { name: 'Georgia', css: 'Georgia, serif' },
      { name: 'Cambria', css: "Cambria, 'Times New Roman', serif" },
      { name: 'Garamond', css: 'Garamond, Georgia, serif' },
      { name: 'Book Antiqua', css: "'Book Antiqua', Palatino, serif" },
      { name: 'Palatino Linotype', css: "'Palatino Linotype', 'Book Antiqua', Palatino, serif" },
    ],
  },
  {
    label: 'Monospace',
    fonts: [
      { name: 'Courier New', css: "'Courier New', Courier, monospace" },
      { name: 'Consolas', css: "Consolas, 'Courier New', monospace" },
      { name: 'Lucida Console', css: "'Lucida Console', Monaco, monospace" },
    ],
  },
  {
    label: 'Lainnya',
    fonts: [
      { name: 'Comic Sans MS', css: "'Comic Sans MS', cursive, sans-serif" },
      { name: 'Impact', css: 'Impact, Charcoal, sans-serif' },
    ],
  },
];

const WORD_FONT_SIZES = ['8', '9', '10', '10.5', '11', '11.5', '12', '14', '16', '18', '20', '24', '28', '36'];

function sanitizeRichHtml(input) {
  const str = String(input || '').trim();
  if (!str) return '';
  if (!/<[a-zA-Z!/]/.test(str)) return str;

  const doc = new DOMParser().parseFromString(str, 'text/html');
  const walk = (node) => {
    const children = Array.from(node.childNodes);
    for (const child of children) {
      if (child.nodeType === Node.TEXT_NODE) continue;
      if (child.nodeType !== Node.ELEMENT_NODE) {
        child.remove();
        continue;
      }
      if (child.tagName === 'FONT') {
        const span = doc.createElement('span');
        const parts = [];
        const face = child.getAttribute('face');
        if (face && /^[a-zA-Z0-9\s\-,'"]+$/.test(face)) parts.push(`font-family: ${face}`);
        const sz = child.getAttribute('size');
        const sizeMap = { 1: '8pt', 2: '10pt', 3: '11pt', 4: '14pt', 5: '18pt', 6: '24pt', 7: '36pt' };
        if (sz && sizeMap[sz]) parts.push(`font-size: ${sizeMap[sz]}`);
        if (parts.length > 0) span.setAttribute('style', parts.join('; '));
        while (child.firstChild) span.appendChild(child.firstChild);
        child.replaceWith(span);
        walk(span);
        continue;
      }
      if (!SAFE_HTML_TAGS.has(child.tagName)) {
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG'].includes(child.tagName)) {
          child.remove();
        } else {
          walk(child);
          child.replaceWith(...child.childNodes);
        }
        continue;
      }
      const attrs = Array.from(child.attributes);
      let alignAttrVal = '';
      for (const attr of attrs) {
        const name = attr.name.toLowerCase();
        if (name === 'align' && /^(left|center|right|justify)$/i.test(attr.value.trim())) {
          alignAttrVal = attr.value.trim().toLowerCase();
          child.removeAttribute(attr.name);
        } else if (name === 'style') {
          const safeDecls = [];
          for (const decl of attr.value.split(';')) {
            const idx = decl.indexOf(':');
            if (idx === -1) continue;
            const prop = decl.slice(0, idx).trim().toLowerCase();
            const val = decl.slice(idx + 1).trim();
            if (SAFE_STYLE_PROPS.has(prop) && /^[a-zA-Z0-9.%#,\s\-'"]+$/.test(val) && !/url\(|expression\(/i.test(val)) {
              safeDecls.push(`${prop}: ${val}`);
            }
          }
          if (safeDecls.length > 0) child.setAttribute('style', safeDecls.join('; '));
          else child.removeAttribute('style');
        } else if (name === 'class') {
          const safeCls = attr.value
            .split(/\s+/)
            .filter((c) => /^(letter-|notulen-|kv-)[a-zA-Z0-9_-]+$/.test(c))
            .join(' ');
          if (safeCls) child.setAttribute('class', safeCls);
          else child.removeAttribute('class');
        } else if ((child.tagName === 'TD' || child.tagName === 'TH') && name === 'colspan') {
          const span = Number(attr.value);
          if (!(span >= 1 && span <= 10)) child.removeAttribute('colspan');
        } else {
          child.removeAttribute(attr.name);
        }
      }
      if (alignAttrVal && !/text-align\s*:/i.test(child.getAttribute('style') || '')) {
        const prev = child.getAttribute('style');
        child.setAttribute('style', prev ? `${prev}; text-align: ${alignAttrVal}` : `text-align: ${alignAttrVal}`);
      }
      walk(child);
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}

function createWordEditor({ containerEl, initialContent, variant = 'letter', onChange }) {
  const MAX_CM = variant === 'notulen' ? 17 : 15;
  const toHtml = (val) => {
    const raw = String(val || '').trim();
    if (!raw) return '<p></p>';
    if (/<(p|ol|ul|table|div|br|b|strong|i|em|u|s)\b/i.test(raw)) {
      return sanitizeRichHtml(raw) || '<p></p>';
    }
    return variant === 'notulen' ? formatDiscussionHtml(raw) : formatLetterBodyHtml(raw);
  };

  let ticksHtml = '';
  for (let i = 0; i <= MAX_CM * 2; i++) {
    const cm = i / 2;
    const pct = (cm / MAX_CM) * 100;
    const isMajor = i % 2 === 0;
    ticksHtml += `<div class="word-ruler-tick ${isMajor ? 'major' : 'minor'}" style="left:${pct}%;"></div>`;
    if (isMajor && cm > 0 && cm < MAX_CM) {
      ticksHtml += `<div class="word-ruler-num" style="left:${pct}%;">${cm}</div>`;
    }
  }

  containerEl.innerHTML = `
    <div class="word-editor-shell">
      <div class="word-ribbon" role="toolbar" aria-label="Menu Pemformatan Dokumen">
        <div class="word-ribbon-group">
          <button type="button" class="word-btn" data-cmd="undo" title="Undo (Ctrl+Z)">↶</button>
          <button type="button" class="word-btn" data-cmd="redo" title="Redo (Ctrl+Y)">↷</button>
        </div>
        <div class="word-ribbon-group">
          <select class="word-select" data-font-family title="Jenis Font" style="max-width:155px;">
            ${WORD_FONT_GROUPS.map((g) => `
              <optgroup label="${escapeHtml(g.label)}">
                ${g.fonts.map((f) => `<option value="${escapeHtml(f.css)}" ${f.name === 'Arial MT' && variant === 'letter' ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}
              </optgroup>
            `).join('')}
          </select>
          <select class="word-select" data-font-size title="Ukuran Font (pt)" style="width:70px;">
            ${WORD_FONT_SIZES.map((sz) => `<option value="${sz}pt" ${sz === (variant === 'notulen' ? '10.5' : '11') ? 'selected' : ''}>${sz}</option>`).join('')}
          </select>
        </div>
        <div class="word-ribbon-group">
          <button type="button" class="word-btn" data-cmd="bold" title="Tebal / Bold (Ctrl+B)"><strong>B</strong></button>
          <button type="button" class="word-btn" data-cmd="italic" title="Miring / Italic (Ctrl+I)"><em>I</em></button>
          <button type="button" class="word-btn" data-cmd="underline" title="Garis Bawah / Underline (Ctrl+U)"><u>U</u></button>
          <button type="button" class="word-btn" data-cmd="strikeThrough" title="Coret / Strikethrough"><s>S</s></button>
        </div>
        <div class="word-ribbon-group">
          <button type="button" class="word-btn" data-align="left" title="Rata Kiri">Kiri</button>
          <button type="button" class="word-btn" data-align="center" title="Rata Tengah">Tengah</button>
          <button type="button" class="word-btn" data-align="right" title="Rata Kanan">Kanan</button>
          <button type="button" class="word-btn" data-align="justify" title="Rata Kiri-Kanan (Justify)">Justify</button>
          <div class="word-dropdown-wrap">
            <button type="button" class="word-btn" data-spacing-toggle title="Spasi Baris & Paragraf (Line and Paragraph Spacing)">⇅ Spasi ▾</button>
            <div class="word-dropdown-menu hidden" data-spacing-menu>
              ${[
                { val: '1.0', label: '1,0' },
                { val: '1.15', label: '1,15' },
                { val: '1.5', label: '1,5' },
                { val: '2.0', label: '2,0' },
                { val: '2.5', label: '2,5' },
                { val: '3.0', label: '3,0' },
              ].map((opt) => `<button type="button" class="word-dropdown-item" data-line-height="${opt.val}"><span>${opt.label}</span><span class="sp-check"></span></button>`).join('')}
              <div class="word-dropdown-sep"></div>
              <button type="button" class="word-dropdown-item" data-space-before><span>Add Space Before Paragraph</span></button>
              <button type="button" class="word-dropdown-item" data-space-after><span>Remove Space After Paragraph</span></button>
              <div class="word-dropdown-sep"></div>
              <button type="button" class="word-dropdown-item" data-space-all><span>Terapkan ke Semua Paragraf</span></button>
            </div>
          </div>
        </div>
        <div class="word-ribbon-group">
          <button type="button" class="word-btn" data-cmd="insertOrderedList" title="Daftar Bernomor (1. 2. 3.)">1. Daftar</button>
          <button type="button" class="word-btn" data-cmd="insertUnorderedList" title="Daftar Poin">• Poin</button>
          <button type="button" class="word-btn" data-indent="-1" title="Kurangi Indentasi (Shift+Tab)">⇤ Geser</button>
          <button type="button" class="word-btn" data-indent="1" title="Tambah Indentasi (Tab)">⇥ Tab</button>
        </div>
        <div class="word-ribbon-group">
          ${variant === 'letter' ? '<button type="button" class="word-btn" data-insert="schedule" title="Sisipkan Blok Hari/Waktu/Tempat/Agenda">+ Jadwal</button>' : ''}
          <button type="button" class="word-btn" data-align-colon title="Ratakan titik dua (:) atas-bawah sesuai penanda Tab Stop pada penggaris">Ratakan :</button>
          <button type="button" class="word-btn" data-add-kv-row title="Tambah baris baru di tabel/blok ':'">+ Baris</button>
          <button type="button" class="word-btn" data-del-kv-row title="Hapus baris aktif pada tabel">- Baris</button>
          <button type="button" class="word-btn" data-cmd="removeFormat" title="Bersihkan Format Teks">Reset Teks</button>
        </div>
      </div>

      <div class="word-ruler-bar">
        <div class="word-ruler-info">
          <span><strong>Penggaris (cm):</strong> Geser biru (Baris 1), hitam (Kiri), <strong style="color:#0c5e78;">└ (Tab Stop :)</strong>, merah (Kanan)</span>
          <span style="display:flex;align-items:center;gap:8px;">
            <span class="ruler-readout">Baris 1: 0.00 cm | Kiri: 0.00 cm | Tab (:): 4.00 cm | Kanan: 0.00 cm</span>
            <button type="button" class="word-btn" data-ruler-all style="height:22px;font-size:11px;padding:0 6px;" title="Terapkan margin Kiri & Kanan penggaris ke seluruh isi surat">Terapkan Semua</button>
            <button type="button" class="word-btn" data-ruler-reset style="height:22px;font-size:11px;padding:0 6px;">Reset</button>
          </span>
        </div>
        <div class="word-ruler-track">
          <div class="word-ruler-active-zone" style="left:0%;right:0%;"></div>
          <div class="word-ruler-ticks">${ticksHtml}</div>
          <div class="ruler-marker first-line" data-marker="firstLine" title="Geser Indentasi Baris Pertama" style="left:0%;"></div>
          <div class="ruler-marker left-indent" data-marker="leftIndent" title="Geser Batas Kiri Paragraf" style="left:0%;"></div>
          <div class="ruler-marker tab-stop" data-marker="tabStop" title="Geser Posisi Tab Stop untuk tanda ':'" style="left:23.5%;"></div>
          <div class="ruler-marker right-indent" data-marker="rightIndent" title="Geser Batas Kanan Paragraf" style="left:100%;"></div>
        </div>
      </div>

      <div class="word-editor-surface ${variant === 'notulen' ? 'notulen-font' : ''}" contenteditable="true" spellcheck="false"></div>
    </div>
  `;

  const surface = containerEl.querySelector('.word-editor-surface');
  const track = containerEl.querySelector('.word-ruler-track');
  const activeZone = containerEl.querySelector('.word-ruler-active-zone');
  const readout = containerEl.querySelector('.ruler-readout');
  const mFirst = containerEl.querySelector('[data-marker="firstLine"]');
  const mLeft = containerEl.querySelector('[data-marker="leftIndent"]');
  const mTab = containerEl.querySelector('[data-marker="tabStop"]');
  const mRight = containerEl.querySelector('[data-marker="rightIndent"]');

  surface.innerHTML = toHtml(initialContent);

  let savedRange = null;
  let rulerState = { firstLineCm: 0, leftCm: 0, tabStopCm: 4.0, rightCm: 0 };

  const pxToCm = (pxStr) => {
    const val = parseFloat(pxStr || '0');
    if (Number.isNaN(val)) return 0;
    if (String(pxStr).endsWith('cm')) return Math.round(val * 4) / 4;
    return Math.round((val / 37.795) * 4) / 4;
  };

  const getActiveBlocks = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !surface.contains(sel.anchorNode)) {
      const first = surface.querySelector('p, li, div');
      return first ? [first] : [];
    }
    const range = sel.getRangeAt(0);
    const findBlock = (n) => {
      let cur = n?.nodeType === Node.TEXT_NODE ? n.parentElement : n;
      while (cur && cur !== surface && !['P', 'LI', 'DIV', 'TD'].includes(cur.tagName)) {
        cur = cur.parentElement;
      }
      return cur && cur !== surface ? cur : null;
    };

    const allCandidates = Array.from(surface.querySelectorAll('p, li, div, td'));
    if (!range.collapsed) {
      const matched = allCandidates.filter((el) => {
        try {
          return range.intersectsNode(el) && !(el.tagName === 'DIV' && el.querySelector('p, li'));
        } catch {
          return false;
        }
      });
      if (matched.length > 0) return matched;
    }

    const single = findBlock(sel.anchorNode);
    if (!single) {
      const first = surface.querySelector('p, li, div');
      return first ? [first] : [];
    }
    return [single];
  };

  const getActiveTable = () => {
    const blocks = getActiveBlocks();
    if (blocks.length === 0) return null;
    return blocks[0].closest('table.letter-kv-table');
  };

  const getAdjacentTabRows = (anchorEl) => {
    if (!anchorEl || !anchorEl.classList?.contains('letter-tab-row')) return anchorEl ? [anchorEl] : [];
    const list = [anchorEl];
    let prev = anchorEl.previousElementSibling;
    while (prev && prev.classList.contains('letter-tab-row')) {
      list.unshift(prev);
      prev = prev.previousElementSibling;
    }
    let next = anchorEl.nextElementSibling;
    while (next && next.classList.contains('letter-tab-row')) {
      list.push(next);
      next = next.nextElementSibling;
    }
    return list;
  };

  const updateRulerVisuals = () => {
    const { firstLineCm, leftCm, tabStopCm, rightCm } = rulerState;
    const firstPct = Math.min(95, Math.max(0, ((leftCm + firstLineCm) / MAX_CM) * 100));
    const leftPct = Math.min(85, Math.max(0, (leftCm / MAX_CM) * 100));
    const tabPct = Math.min(92, Math.max(8, ((leftCm + tabStopCm) / MAX_CM) * 100));
    const rightFromLeftPct = Math.max(15, Math.min(100, ((MAX_CM - rightCm) / MAX_CM) * 100));

    mFirst.style.left = `${firstPct}%`;
    mLeft.style.left = `${leftPct}%`;
    mTab.style.left = `${tabPct}%`;
    mRight.style.left = `${rightFromLeftPct}%`;
    activeZone.style.left = `${leftPct}%`;
    activeZone.style.right = `${100 - rightFromLeftPct}%`;
    readout.textContent = `Baris 1: ${firstLineCm.toFixed(2)} cm | Kiri: ${leftCm.toFixed(2)} cm | Tab (:): ${tabStopCm.toFixed(2)} cm | Kanan: ${rightCm.toFixed(2)} cm`;
  };

  const fontFamilySel = containerEl.querySelector('[data-font-family]');
  const fontSizeSel = containerEl.querySelector('[data-font-size]');

  const syncRulerFromSelection = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && surface.contains(sel.anchorNode)) {
      const el = sel.anchorNode.nodeType === Node.TEXT_NODE ? sel.anchorNode.parentElement : sel.anchorNode;
      if (el) {
        const cs = window.getComputedStyle(el);
        const famLower = (cs.fontFamily || '').toLowerCase();
        for (const opt of fontFamilySel.options) {
          const primary = opt.textContent.trim().toLowerCase();
          if (famLower.includes(primary)) {
            fontFamilySel.value = opt.value;
            break;
          }
        }
        const px = parseFloat(cs.fontSize || '14.66');
        const pt = Math.round((px * 0.75) * 2) / 2;
        const matchSize = WORD_FONT_SIZES.find((s) => Math.abs(Number(s) - pt) < 0.3);
        if (matchSize) fontSizeSel.value = `${matchSize}pt`;
      }
    }
    const tbl = getActiveTable();
    if (tbl) {
      rulerState.leftCm = Math.max(0, pxToCm(tbl.style.marginLeft));
      const firstLabel = tbl.querySelector('td.kv-label');
      if (firstLabel && firstLabel.style.width) {
        rulerState.tabStopCm = Math.max(1.5, pxToCm(firstLabel.style.width));
      }
      updateRulerVisuals();
      return;
    }
    const blocks = getActiveBlocks();
    if (blocks.length > 0) {
      const b = blocks[0];
      rulerState.firstLineCm = Math.max(0, pxToCm(b.style.textIndent));
      rulerState.leftCm = Math.max(0, pxToCm(b.style.marginLeft));
      rulerState.rightCm = Math.max(0, pxToCm(b.style.marginRight));
      const lbl = b.querySelector('.letter-tab-label');
      if (lbl && lbl.style.width) {
        rulerState.tabStopCm = Math.max(1.5, pxToCm(lbl.style.width));
      }
      updateRulerVisuals();
    }
  };

  const emitChange = () => {
    if (typeof onChange === 'function') {
      onChange(sanitizeRichHtml(surface.innerHTML));
    }
  };

  const applyTabStopWidth = () => {
    const tbl = getActiveTable();
    if (tbl) {
      tbl.querySelectorAll('td.kv-label').forEach((td) => {
        td.style.width = `${rulerState.tabStopCm}cm`;
      });
    } else {
      const blocks = getActiveBlocks();
      const targetRows = blocks[0]?.classList?.contains('letter-tab-row')
        ? getAdjacentTabRows(blocks[0])
        : surface.querySelectorAll('.letter-tab-row');
      targetRows.forEach((row) => {
        const lbl = row.querySelector('.letter-tab-label');
        if (lbl) lbl.style.width = `${rulerState.tabStopCm}cm`;
      });
    }
    updateRulerVisuals();
    emitChange();
  };

  const applyRulerToActive = () => {
    const blocks = getActiveBlocks();
    const seenTables = new Set();
    const seenRows = new Set();

    for (const b of blocks) {
      const tbl = b.closest('table.letter-kv-table');
      if (tbl) {
        if (!seenTables.has(tbl)) {
          seenTables.add(tbl);
          tbl.style.marginLeft = rulerState.leftCm > 0 ? `${rulerState.leftCm}cm` : '';
          tbl.style.marginRight = rulerState.rightCm > 0 ? `${rulerState.rightCm}cm` : '';
        }
        continue;
      }
      if (b.classList?.contains('letter-tab-row')) {
        const group = blocks.length === 1 ? getAdjacentTabRows(b) : [b];
        group.forEach((row) => {
          if (seenRows.has(row)) return;
          seenRows.add(row);
          row.style.marginLeft = rulerState.leftCm > 0 ? `${rulerState.leftCm}cm` : '';
          row.style.marginRight = rulerState.rightCm > 0 ? `${rulerState.rightCm}cm` : '';
        });
      } else {
        b.style.textIndent = rulerState.firstLineCm > 0 ? `${rulerState.firstLineCm}cm` : '';
        b.style.marginLeft = rulerState.leftCm > 0 ? `${rulerState.leftCm}cm` : '';
        b.style.marginRight = rulerState.rightCm > 0 ? `${rulerState.rightCm}cm` : '';
      }
    }
    updateRulerVisuals();
    emitChange();
  };

  const saveSelection = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && surface.contains(sel.anchorNode)) {
      savedRange = sel.getRangeAt(0).cloneRange();
    }
  };

  const restoreSelection = () => {
    surface.focus();
    if (savedRange) {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(savedRange);
    }
  };

  const placeCaretAtEnd = (el) => {
    surface.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    savedRange = range.cloneRange();
  };

  const convertBlockToTabRow = (block, splitLabel, splitValue) => {
    const p = document.createElement('p');
    p.className = 'letter-tab-row';
    if (rulerState.leftCm > 0) p.style.marginLeft = `${rulerState.leftCm}cm`;
    const span = document.createElement('span');
    span.className = 'letter-tab-label';
    span.style.width = `${rulerState.tabStopCm}cm`;
    span.textContent = splitLabel;
    p.appendChild(span);
    const restText = splitValue !== undefined ? `: ${splitValue}` : ': ';
    const textNode = document.createTextNode(restText);
    p.appendChild(textNode);
    block.replaceWith(p);
    return { row: p, textNode };
  };

  // Font Family & Font Size commands
  const applyInlineStyleSelection = (styleProp, styleVal) => {
    restoreSelection();
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed && surface.contains(sel.anchorNode)) {
      const markerToken = '__AMS_FMT_SPAN__';
      document.execCommand('fontName', false, markerToken);
      surface.querySelectorAll(`font[face="${markerToken}"]`).forEach((fontEl) => {
        const span = document.createElement('span');
        span.style[styleProp] = styleVal;
        while (fontEl.firstChild) span.appendChild(fontEl.firstChild);
        fontEl.replaceWith(span);
      });
    } else {
      getActiveBlocks().forEach((b) => {
        b.style[styleProp] = styleVal;
      });
    }
    saveSelection();
    emitChange();
  };

  fontFamilySel.addEventListener('change', () => {
    applyInlineStyleSelection('fontFamily', fontFamilySel.value);
  });

  fontSizeSel.addEventListener('change', () => {
    applyInlineStyleSelection('fontSize', fontSizeSel.value);
  });

  // Explicit Alignment commands (guarantees 1:1 Editor <-> Preview parity)
  containerEl.querySelectorAll('[data-align]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      restoreSelection();
      const alignVal = btn.dataset.align;
      const blocks = getActiveBlocks();
      blocks.forEach((b) => {
        b.style.textAlign = alignVal;
      });
      saveSelection();
      emitChange();
    });
  });

  // Ribbon commands
  containerEl.querySelectorAll('[data-cmd]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      restoreSelection();
      document.execCommand(btn.dataset.cmd, false, null);
      saveSelection();
      emitChange();
    });
  });

  // Tab / Shift+Tab indent buttons
  containerEl.querySelectorAll('[data-indent]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      restoreSelection();
      const delta = Number(btn.dataset.indent) * 1.25;
      rulerState.leftCm = Math.min(8, Math.max(0, Math.round((rulerState.leftCm + delta) * 4) / 4));
      applyRulerToActive();
    });
  });

  // Line & Paragraph Spacing dropdown (MS Word style)
  const spacingBtn = containerEl.querySelector('[data-spacing-toggle]');
  const spacingMenu = containerEl.querySelector('[data-spacing-menu]');
  const spaceBeforeBtn = containerEl.querySelector('[data-space-before]');
  const spaceAfterBtn = containerEl.querySelector('[data-space-after]');
  const spaceAllBtn = containerEl.querySelector('[data-space-all]');

  const syncSpacingMenuUi = () => {
    const blocks = getActiveBlocks();
    const ref = blocks[0];
    const curLh = ref?.style?.lineHeight || '1.5';
    const hasBefore = ref && parseFloat(ref.style.marginTop || '0') > 0;
    const curBottom = ref ? ref.style.marginBottom : '';
    const hasAfter = curBottom === '' ? true : parseFloat(curBottom) > 0;

    spacingMenu.querySelectorAll('[data-line-height]').forEach((itemBtn) => {
      const match = parseFloat(itemBtn.dataset.lineHeight) === parseFloat(curLh);
      itemBtn.classList.toggle('selected', match);
      const chk = itemBtn.querySelector('.sp-check');
      if (chk) chk.textContent = match ? '✓' : '';
    });

    spaceBeforeBtn.querySelector('span').textContent = hasBefore
      ? 'Remove Space Before Paragraph'
      : 'Add Space Before Paragraph';
    spaceAfterBtn.querySelector('span').textContent = hasAfter
      ? 'Remove Space After Paragraph'
      : 'Add Space After Paragraph';
  };

  spacingBtn.addEventListener('mousedown', (e) => e.preventDefault());
  spacingBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const opening = spacingMenu.classList.contains('hidden');
    if (opening) {
      syncSpacingMenuUi();
      spacingMenu.classList.remove('hidden');
    } else {
      spacingMenu.classList.add('hidden');
    }
  });

  spacingMenu.addEventListener('mousedown', (e) => e.preventDefault());

  spacingMenu.querySelectorAll('[data-line-height]').forEach((itemBtn) => {
    itemBtn.addEventListener('click', () => {
      restoreSelection();
      const val = itemBtn.dataset.lineHeight;
      getActiveBlocks().forEach((b) => {
        b.style.lineHeight = val;
      });
      spacingMenu.classList.add('hidden');
      emitChange();
    });
  });

  spaceBeforeBtn.addEventListener('click', () => {
    restoreSelection();
    const blocks = getActiveBlocks();
    const hasBefore = blocks[0] && parseFloat(blocks[0].style.marginTop || '0') > 0;
    blocks.forEach((b) => {
      b.style.marginTop = hasBefore ? '0px' : '10pt';
    });
    spacingMenu.classList.add('hidden');
    emitChange();
  });

  spaceAfterBtn.addEventListener('click', () => {
    restoreSelection();
    const blocks = getActiveBlocks();
    const curBottom = blocks[0] ? blocks[0].style.marginBottom : '';
    const hasAfter = curBottom === '' ? true : parseFloat(curBottom) > 0;
    blocks.forEach((b) => {
      b.style.marginBottom = hasAfter ? '0px' : '10pt';
    });
    spacingMenu.classList.add('hidden');
    emitChange();
  });

  spaceAllBtn.addEventListener('click', () => {
    restoreSelection();
    const ref = getActiveBlocks()[0];
    const lh = ref?.style?.lineHeight || '1.5';
    const mt = ref?.style?.marginTop || '';
    const mb = ref?.style?.marginBottom || '';
    surface.querySelectorAll('p, li').forEach((el) => {
      el.style.lineHeight = lh;
      if (mt) el.style.marginTop = mt;
      if (mb) el.style.marginBottom = mb;
    });
    spacingMenu.classList.add('hidden');
    emitChange();
    showToast('Spasi diterapkan ke seluruh paragraf.', 'success');
  });

  document.addEventListener('click', (e) => {
    if (!containerEl.contains(e.target)) {
      spacingMenu.classList.add('hidden');
    }
  });

  // Ratakan ":" button: converts current & neighboring "Label : Value" paragraphs into vertically aligned rows
  containerEl.querySelector('[data-align-colon]')?.addEventListener('mousedown', (e) => e.preventDefault());
  containerEl.querySelector('[data-align-colon]')?.addEventListener('click', () => {
    restoreSelection();
    const tbl = getActiveTable();
    if (tbl) {
      applyTabStopWidth();
      return;
    }

    const blocks = getActiveBlocks();
    if (blocks.length === 0) return;
    const anchor = blocks[0];

    const isColonCandidate = (el) => {
      if (!el || !['P', 'DIV'].includes(el.tagName)) return false;
      if (el.classList.contains('letter-tab-row')) return true;
      return /^[^:\n]{1,40}\s*:\s*.*$/.test(el.textContent.trim());
    };

    if (!isColonCandidate(anchor)) {
      return showToast('Letakkan kursor di baris yang memiliki tanda ":" (mis. Hari / Tanggal : ...), lalu klik Ratakan :', 'error');
    }

    const group = [anchor];
    let prev = anchor.previousElementSibling;
    while (isColonCandidate(prev)) {
      group.unshift(prev);
      prev = prev.previousElementSibling;
    }
    let next = anchor.nextElementSibling;
    while (isColonCandidate(next)) {
      group.push(next);
      next = next.nextElementSibling;
    }

    let lastRow = null;
    for (const el of group) {
      if (el.classList.contains('letter-tab-row')) {
        const lbl = el.querySelector('.letter-tab-label');
        if (lbl) lbl.style.width = `${rulerState.tabStopCm}cm`;
        if (rulerState.leftCm > 0) el.style.marginLeft = `${rulerState.leftCm}cm`;
        lastRow = el;
      } else {
        const txt = el.textContent.trim();
        const colonIdx = txt.indexOf(':');
        if (colonIdx !== -1) {
          const labelPart = txt.slice(0, colonIdx).trim();
          const valPart = txt.slice(colonIdx + 1).trim();
          const res = convertBlockToTabRow(el, labelPart, valPart);
          lastRow = res.row;
        }
      }
    }
    if (lastRow) placeCaretAtEnd(lastRow);
    updateRulerVisuals();
    emitChange();
  });

  // + Baris button (adds a row inside schedule table OR inserts a new aligned ":" row)
  containerEl.querySelector('[data-add-kv-row]')?.addEventListener('mousedown', (e) => e.preventDefault());
  containerEl.querySelector('[data-add-kv-row]')?.addEventListener('click', () => {
    restoreSelection();
    const tbl = getActiveTable();
    if (tbl) {
      const blocks = getActiveBlocks();
      const curTr = blocks[0]?.closest('tr');
      const newTr = document.createElement('tr');
      newTr.innerHTML = `<td class="kv-label" style="width:${rulerState.tabStopCm}cm;">[Label]</td><td class="kv-colon">:</td><td>[Isi]</td>`;
      if (curTr && curTr.parentNode) {
        curTr.after(newTr);
      } else {
        (tbl.tBodies[0] || tbl).appendChild(newTr);
      }
      placeCaretAtEnd(newTr.cells[0]);
      emitChange();
      return;
    }

    const p = document.createElement('p');
    p.className = 'letter-tab-row';
    if (rulerState.leftCm > 0) p.style.marginLeft = `${rulerState.leftCm}cm`;
    p.innerHTML = `<span class="letter-tab-label" style="width:${rulerState.tabStopCm}cm;">[Label]</span>: [Isi]`;
    const blocks = getActiveBlocks();
    if (blocks.length > 0 && blocks[0].parentNode === surface) {
      blocks[0].after(p);
    } else {
      surface.appendChild(p);
    }
    placeCaretAtEnd(p);
    emitChange();
  });

  // - Baris button
  containerEl.querySelector('[data-del-kv-row]')?.addEventListener('mousedown', (e) => e.preventDefault());
  containerEl.querySelector('[data-del-kv-row]')?.addEventListener('click', () => {
    restoreSelection();
    const tbl = getActiveTable();
    if (tbl) {
      const tr = getActiveBlocks()[0]?.closest('tr');
      if (tr) {
        if (tbl.rows.length <= 1) tbl.remove();
        else tr.remove();
        emitChange();
      }
      return;
    }
    const blocks = getActiveBlocks();
    if (blocks[0]?.classList?.contains('letter-tab-row')) {
      blocks[0].remove();
      emitChange();
    }
  });

  // Insert Schedule Block button
  containerEl.querySelector('[data-insert="schedule"]')?.addEventListener('mousedown', (e) => e.preventDefault());
  containerEl.querySelector('[data-insert="schedule"]')?.addEventListener('click', () => {
    restoreSelection();
    const indentVal = rulerState.leftCm > 0 ? rulerState.leftCm : 1.25;
    const leftStyle = ` style="margin-left:${indentVal}cm;"`;
    const wStyle = `style="width:${rulerState.tabStopCm}cm;"`;
    const tableHtml = `
      <table class="letter-kv-table"${leftStyle}>
        <tr><td class="kv-label" ${wStyle}>Hari / Tanggal</td><td class="kv-colon">:</td><td>[Rabu / Tanggal]</td></tr>
        <tr><td class="kv-label" ${wStyle}>Waktu</td><td class="kv-colon">:</td><td>[13.30 WIB s/d Selesai]</td></tr>
        <tr><td class="kv-label" ${wStyle}>Tempat</td><td class="kv-colon">:</td><td>[Lokasi Kegiatan]</td></tr>
        <tr><td class="kv-label" ${wStyle}>Agenda</td><td class="kv-colon">:</td><td>[Agenda Kegiatan]</td></tr>
      </table><p></p>
    `;
    document.execCommand('insertHTML', false, tableHtml);
    emitChange();
  });

  // Apply ruler left/right margins to all paragraphs and tables
  containerEl.querySelector('[data-ruler-all]')?.addEventListener('click', () => {
    surface.querySelectorAll('p, ol, ul, table.letter-kv-table').forEach((el) => {
      el.style.marginLeft = rulerState.leftCm > 0 ? `${rulerState.leftCm}cm` : '';
      el.style.marginRight = rulerState.rightCm > 0 ? `${rulerState.rightCm}cm` : '';
    });
    updateRulerVisuals();
    emitChange();
    showToast('Margin kiri & kanan diterapkan ke seluruh isi.', 'success');
  });

  // Reset ruler
  containerEl.querySelector('[data-ruler-reset]').addEventListener('click', () => {
    rulerState = { firstLineCm: 0, leftCm: 0, tabStopCm: 4.0, rightCm: 0 };
    applyRulerToActive();
    applyTabStopWidth();
  });

  // Ruler dragging
  containerEl.querySelectorAll('.ruler-marker').forEach((marker) => {
    marker.addEventListener('mousedown', (e) => {
      e.preventDefault();
      restoreSelection();
      const type = marker.dataset.marker;
      const rect = track.getBoundingClientRect();

      const onMove = (ev) => {
        const relX = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
        const cmPos = Math.round(((relX / rect.width) * MAX_CM) * 4) / 4;
        if (type === 'firstLine') {
          rulerState.firstLineCm = Math.max(0, Math.min(6, Math.round((cmPos - rulerState.leftCm) * 4) / 4));
          applyRulerToActive();
        } else if (type === 'leftIndent') {
          rulerState.leftCm = Math.max(0, Math.min(MAX_CM - rulerState.rightCm - 3, cmPos));
          applyRulerToActive();
        } else if (type === 'tabStop') {
          rulerState.tabStopCm = Math.max(1.5, Math.min(10, Math.round((cmPos - rulerState.leftCm) * 4) / 4));
          applyTabStopWidth();
        } else if (type === 'rightIndent') {
          rulerState.rightCm = Math.max(0, Math.min(MAX_CM - rulerState.leftCm - 3, Math.round((MAX_CM - cmPos) * 4) / 4));
          applyRulerToActive();
        }
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  });

  // Handle Tab key inside surface: indent if at line start, OR insert Tab Stop ":" alignment if after label text
  surface.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      const blocks = getActiveBlocks();
      if (blocks.length > 0 && blocks[0].tagName === 'TD') {
        return; // allow normal table cell navigation
      }
      e.preventDefault();
      const block = blocks[0];
      const sel = window.getSelection();

      if (!e.shiftKey && block && ['P', 'DIV'].includes(block.tagName) && !block.classList.contains('letter-tab-row') && sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        const preRange = document.createRange();
        preRange.selectNodeContents(block);
        preRange.setEnd(range.startContainer, range.startOffset);
        const beforeText = preRange.toString().trim();

        if (beforeText.length > 0) {
          const postRange = document.createRange();
          postRange.selectNodeContents(block);
          postRange.setStart(range.endContainer, range.endOffset);
          const afterText = postRange.toString().replace(/^\s*:\s*/, '').trim();
          const { textNode } = convertBlockToTabRow(block, beforeText.replace(/\s*:\s*$/, ''), afterText);

          // Place caret right after ": "
          const caretRange = document.createRange();
          caretRange.setStart(textNode, Math.min(2, textNode.length));
          caretRange.collapse(true);
          sel.removeAllRanges();
          sel.addRange(caretRange);
          savedRange = caretRange.cloneRange();
          emitChange();
          return;
        }
      }

      const step = e.shiftKey ? -1.25 : 1.25;
      if (rulerState.firstLineCm === 0 && !e.shiftKey && rulerState.leftCm === 0) {
        rulerState.firstLineCm = 1.25;
      } else {
        rulerState.leftCm = Math.min(8, Math.max(0, Math.round((rulerState.leftCm + step) * 4) / 4));
        if (e.shiftKey && rulerState.leftCm === 0) rulerState.firstLineCm = 0;
      }
      applyRulerToActive();
    }
  });

  surface.addEventListener('input', () => {
    saveSelection();
    emitChange();
  });
  surface.addEventListener('keyup', () => {
    saveSelection();
    syncRulerFromSelection();
  });
  surface.addEventListener('mouseup', () => {
    saveSelection();
    syncRulerFromSelection();
  });

  updateRulerVisuals();

  return {
    getHtml: () => sanitizeRichHtml(surface.innerHTML),
    setContent: (val) => {
      surface.innerHTML = toHtml(val);
      rulerState = { firstLineCm: 0, leftCm: 0, rightCm: 0 };
      updateRulerVisuals();
      emitChange();
    },
  };
}

async function openOutgoingEditor(item = null) {
  const isEdit = Boolean(item);
  const today = new Date().toISOString().slice(0, 10);
  const org = state.org || {};

  let suggestedNo = item?.letter_no || '';
  if (!isEdit) {
    try {
      const next = await api(`/api/outgoing/next-number?letter_date=${today}&unit_code=${encodeURIComponent(org.unit_code || 'DPC-UP3PKU')}&classification_code=UMM`);
      suggestedNo = next.letterNo;
    } catch {
      suggestedNo = '';
    }
  }

  let historyLogs = [];
  if (isEdit) {
    try {
      const logRes = await api(`/api/audit-logs?entity_type=surat_keluar&entity_id=${item.id}&limit=50`);
      historyLogs = logRes.items || [];
    } catch {
      historyLogs = [];
    }
  }

  const isApprovedStatus = (st) => ['Disetujui', 'Terkirim', 'Diarsipkan'].includes(st);
  const isLockedApproved = isEdit && isApprovedStatus(item?.status);
  const canEditSignMode = isApprovedStatus(item?.status) && state.user.role === 'pimpinan' && state.user.unit_code === item?.unit_code;
  const activeUnitCode = item?.unit_code || state.user?.unit_code || org.unit_code || 'DPC-UP3PKU';
  let initialRecUnits = [];
  if (item?.recipient_units) {
    try {
      const parsed = typeof item.recipient_units === 'string' ? JSON.parse(item.recipient_units) : item.recipient_units;
      if (Array.isArray(parsed)) initialRecUnits = parsed;
    } catch {
      initialRecUnits = [];
    }
  }
  const initialRecType = item?.recipient_type === 'internal' || (!isEdit && state.units.length > 0 && item?.recipient_type === 'internal')
    ? 'internal'
    : (item?.recipient_type || 'eksternal');
  const container = document.getElementById('page-content');
  document.getElementById('page-title').textContent = isEdit ? `Edit Surat Keluar — ${item.letter_no}` : 'Buat Surat Keluar Baru';
  document.getElementById('page-subtitle').textContent = 'Gunakan tab di bawah untuk mengisi data surat, mengetik isi surat secara leluasa, lampiran, dan pratinjau A4';

  container.innerHTML = `
    <div class="editor-topbar">
      <div class="editor-topbar-left">
        <button type="button" id="btn-back-outgoing" class="btn btn-secondary btn-sm">← Kembali</button>
        <strong>${isEdit ? escapeHtml(item.agenda_no) : 'Surat Baru'}</strong>
        ${isEdit ? badgeStatus(item.status) : '<span class="badge badge-menunggu">Menunggu ACC Ketua</span>'}
      </div>
      <div class="editor-topbar-right">
        <button type="button" id="btn-editor-print" class="btn btn-secondary btn-sm">Cetak / Simpan PDF (A4)</button>
        ${isLockedApproved && state.user.role === 'super_admin'
          ? '<button type="button" id="btn-editor-revert" class="btn btn-secondary btn-sm">Kembalikan ke Belum ACC</button>'
          : ''}
        ${!isLockedApproved
          ? `<button type="submit" form="outgoing-form" class="btn btn-primary btn-sm">${isEdit ? 'Simpan Perubahan' : 'Kirim ke Ketua untuk ACC'}</button>`
          : '<span class="badge badge-disetujui">Sudah Terbit (Terkunci)</span>'}
      </div>
    </div>

    <div class="doc-tab-shell">
      <div class="doc-tab-bar" role="tablist">
        <button type="button" class="doc-tab-btn active" data-doc-tab="meta">
          <span class="doc-tab-icon">✉</span> Surat Keluar
        </button>
        <button type="button" class="doc-tab-btn" data-doc-tab="body">
          <span class="doc-tab-icon">📄</span> Isi Surat
        </button>
        <button type="button" class="doc-tab-btn" data-doc-tab="attachment">
          <span class="doc-tab-icon">📎</span> Lampiran
        </button>
        <button type="button" class="doc-tab-btn" data-doc-tab="history">
          <span class="doc-tab-icon">🕒</span> Riwayat Catatan
        </button>
        <button type="button" class="doc-tab-btn" data-doc-tab="preview">
          <span class="doc-tab-icon">👁</span> Preview A4
        </button>
      </div>

      <form id="outgoing-form">
        <!-- TAB 1: METADATA SURAT KELUAR -->
        <div class="doc-tab-panel" data-doc-panel="meta">
          ${isLockedApproved ? `
            <div class="alert alert-danger" style="margin-bottom:14px;">
              <strong>Surat Sudah Disetujui / Terbit &amp; Terkunci.</strong> Isi surat tidak dapat diedit lagi kecuali <strong>Super Admin</strong> mengembalikan status menjadi belum disetujui.
            </div>
          ` : ''}
          ${!isEdit && state.templates.length > 0 ? `
            <div class="form-group">
              <label>Gunakan Template Surat Resmi SP PLN (Opsional)</label>
              <select id="tpl-selector">
                <option value="">-- Pilih Template untuk Isi Otomatis --</option>
                ${state.templates.map((t) => `<option value="${t.id}">${escapeHtml(t.name)} (${escapeHtml(t.classification_code)})</option>`).join('')}
              </select>
            </div>
          ` : ''}

          <div class="form-grid-3">
            <div class="form-group">
              <label>Tanggal Surat *</label>
              <input name="letter_date" id="sk-form-date" type="date" required value="${escapeHtml(item?.letter_date || today)}" />
            </div>
            <div class="form-group">
              <label>Kode Klasifikasi</label>
              <select name="classification_code" id="sk-form-class">
                ${CLASSIFICATIONS.map((c) => `<option value="${c.code}" ${item?.classification_code === c.code ? 'selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
              </select>
            </div>
            <div class="form-group">
              <label>Kategori</label>
              <select name="category" id="sk-form-cat">
                ${CATEGORIES.map((c) => `<option value="${c}" ${item?.category === c ? 'selected' : ''}>${c}</option>`).join('')}
              </select>
            </div>
          </div>

          <div class="form-group">
            <label>Perihal *</label>
            <input name="subject" id="sk-form-subject" required value="${escapeHtml(item?.subject || '')}" placeholder="Tulis ringkasan pokok/perihal surat secara lengkap" />
          </div>

          <div class="form-grid-3">
            <div class="form-group">
              <label>Nomor Surat *</label>
              <div style="display:flex;gap:6px;">
                <input name="letter_no" id="sk-form-no" required value="${escapeHtml(suggestedNo)}" />
                ${!isEdit ? '<button type="button" id="btn-gen-no" class="btn btn-secondary btn-sm">Generate</button>' : ''}
              </div>
            </div>
            <div class="form-group">
              <label>Unit Organisasi Pembuat</label>
              <input name="unit_code" id="sk-form-unit" value="${escapeHtml(activeUnitCode)}" readonly />
            </div>
            <div class="form-group">
              <label>Persetujuan Terbit</label>
              <div style="padding:8px 12px;border-radius:8px;background:#f8fafc;border:1px solid #dbe3ec;font-size:12.5px;color:#334155;">
                Wajib ACC <strong>Ketua ${escapeHtml(org.short_label || activeUnitCode)}</strong> (${escapeHtml(org.ketua_name || 'Ketua')})
              </div>
            </div>
          </div>

          <div class="form-group">
            <label>Jenis &amp; Menu Penerima Surat (Kepada Yth.) *</label>
            <div class="recipient-mode-switch">
              <label class="recipient-mode-option ${initialRecType === 'internal' ? 'active' : ''}" id="rec-opt-internal">
                <input type="radio" name="recipient_type" value="internal" ${initialRecType === 'internal' ? 'checked' : ''} style="width:auto;" />
                Internal (Ketua DPD / Ketua DPC — Sinkron Digital)
              </label>
              <label class="recipient-mode-option ${initialRecType !== 'internal' ? 'active' : ''}" id="rec-opt-eksternal">
                <input type="radio" name="recipient_type" value="eksternal" ${initialRecType !== 'internal' ? 'checked' : ''} style="width:auto;" />
                Eksternal (Ketik Nama Manual)
              </label>
            </div>

            <div id="rec-internal-box" class="recipient-internal-panel ${initialRecType === 'internal' ? '' : 'hidden'}">
              <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
                <span class="muted-text">Pilih Ketua DPD / Ketua DPC tujuan. Surat yang telah disetujui Ketua pengirim akan <strong>otomatis masuk secara digital</strong> ke akun Ketua tujuan.</span>
                <div style="display:flex;gap:6px;">
                  <button type="button" id="btn-rec-all-dpc" class="btn btn-secondary btn-sm">Pilih Semua DPC</button>
                  <button type="button" id="btn-rec-clear" class="btn btn-secondary btn-sm">Bersihkan</button>
                </div>
              </div>
              <div class="recipient-unit-grid">
                ${state.units.map((u) => `
                  <label class="recipient-unit-chip">
                    <input type="checkbox" class="rec-unit-checkbox" value="${escapeHtml(u.unit_code)}"
                      data-label="${escapeHtml(u.recipient_label)}"
                      data-city="${escapeHtml(u.city || 'Tempat')}"
                      data-ketua="${escapeHtml(u.ketua_full_name || '')}"
                      ${initialRecUnits.includes(u.unit_code) ? 'checked' : ''} />
                    <div>
                      <strong>${escapeHtml(u.recipient_label)}</strong>${u.unit_code === activeUnitCode ? ' <span class="muted-text">(Unit Anda)</span>' : ''}<br />
                      <span class="muted-text">${escapeHtml(u.ketua_full_name || u.unit_code)}</span>
                    </div>
                  </label>
                `).join('')}
              </div>
            </div>
          </div>

          <div class="form-grid-2">
            <div class="form-group">
              <label>Tujuan / Penerima Surat (Teks pada Kop Kepada Yth.) *</label>
              <textarea name="recipient" id="sk-form-recipient" rows="4" required placeholder="Pilih tujuan internal di atas atau ketik tujuan eksternal secara manual...">${escapeHtml(item?.recipient || '')}</textarea>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;">
              <div class="form-group" style="margin-bottom:4px;">
                <label>Lokasi Tujuan</label>
                <input name="recipient_address" id="sk-form-rec-addr" value="${escapeHtml(item?.recipient_address || 'Tempat')}" placeholder="Mis. Tempat / Jakarta" />
              </div>
              <div class="form-grid-2" style="margin-bottom:0;">
                <div class="form-group" style="margin-bottom:0;">
                  <label>Sifat Surat</label>
                  <select name="priority" id="sk-form-priority">
                    ${PRIORITIES.map((p) => `<option value="${p}" ${item?.priority === p ? 'selected' : ''}>${p}</option>`).join('')}
                  </select>
                </div>
                <div class="form-group" style="margin-bottom:0;">
                  <label>Keterangan Lampiran</label>
                  <input name="attachment_text" id="sk-form-att" value="${escapeHtml(item?.attachment_text || '-')}" placeholder="Mis. Ada / 1 berkas / -" />
                </div>
              </div>
            </div>
          </div>

          <div class="form-grid-2">
            <div class="form-group">
              <label>Tembusan (opsional, pisahkan dengan baris baru)</label>
              <textarea name="tembusan" id="sk-form-tembusan" rows="2" placeholder="Kosongkan jika tidak ada">${escapeHtml(item?.tembusan || '')}</textarea>
            </div>
            <div class="form-group">
              <label>Mode TTD (Aktif setelah disetujui Ketua)</label>
              <select name="ttd_mode" id="sk-form-ttd" ${canEditSignMode ? '' : 'disabled'}>
                <option value="manual" ${(item?.ttd_mode || 'manual') === 'manual' ? 'selected' : ''}>TTD Basah</option>
                <option value="digital" ${item?.ttd_mode === 'digital' ? 'selected' : ''}>TTD Digital</option>
              </select>
            </div>
          </div>

          <div style="background:#f8fafc;padding:12px;border-radius:8px;border:1px solid #e2e8f0;margin-bottom:14px;">
            <strong style="font-size:12px;">Penandatangan Surat (Ketua)</strong>
            <div class="form-grid-3" style="margin-top:8px;">
              <div class="form-group" style="margin-bottom:0;"><label>Jabatan</label><input name="signer_right_title" id="sk-form-sign-title" value="${escapeHtml(item?.signer_right_title ?? org.ketua_title ?? 'KETUA')}" /></div>
              <div class="form-group" style="margin-bottom:0;"><label>Nama Lengkap</label><input name="signer_right_name" id="sk-form-sign-name" value="${escapeHtml(item?.signer_right_name ?? org.ketua_name ?? '')}" /></div>
              <div class="form-group" style="margin-bottom:0;"><label>NIP (Opsional)</label><input name="signer_right_nip" id="sk-form-sign-nip" value="${escapeHtml(item?.signer_right_nip ?? org.ketua_nip ?? '')}" /></div>
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;">
            <button type="button" class="btn btn-primary" data-jump-tab="body">Lanjut Mengetik Isi Surat →</button>
          </div>
        </div>

        <!-- TAB 2: ISI SURAT (FULL A4 WIDTH MS WORD EDITOR) -->
        <div class="doc-tab-panel hidden" data-doc-panel="body">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
            <span class="muted-text">Area pengetikan isi surat otomatis rata di bawah titik dua (:) Nomor/Perihal (garis vertikal kiri adalah batas kolom :).</span>
            <button type="button" class="btn btn-secondary btn-sm" data-jump-tab="preview">Lihat Preview Hasil (A4) →</button>
          </div>
          <div class="word-page-canvas-wrap">
            <div class="word-page-shell" id="sk-word-editor"></div>
          </div>
        </div>

        <!-- TAB 3: LAMPIRAN -->
        <div class="doc-tab-panel hidden" data-doc-panel="attachment">
          <div class="form-group">
            <label>Upload Scan Surat Bertandatangan / Berkas Lampiran (PDF, PNG, JPG, DOC/DOCX maks. 10 MB)</label>
            <input name="attachment" id="sk-form-file" type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx" />
          </div>
          ${item?.file_id ? `
            <div class="alert alert-info" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
              <div>
                <strong>Lampiran Tersimpan:</strong> ${escapeHtml(item.file_name)}
              </div>
              <a href="/api/files/${item.file_id}" target="_blank" class="btn btn-secondary btn-sm">Buka / Unduh Lampiran</a>
            </div>
          ` : '<p class="muted-text">Belum ada file lampiran yang diunggah untuk surat ini.</p>'}
        </div>

        <!-- TAB 4: RIWAYAT CATATAN -->
        <div class="doc-tab-panel hidden" data-doc-panel="history">
          ${isEdit ? `
            <div class="detail-grid" style="margin-bottom:16px;">
              <div class="detail-item"><label>No. Agenda</label><div>${escapeHtml(item.agenda_no)}</div></div>
              <div class="detail-item"><label>Status Saat Ini</label><div>${badgeStatus(item.status)}</div></div>
              <div class="detail-item"><label>Dibuat Oleh</label><div>${escapeHtml(item.created_by_name || '-')} (${escapeHtml(new Date(item.created_at).toLocaleString('id-ID'))})</div></div>
              <div class="detail-item"><label>Disetujui Oleh</label><div>${item.approved_by_name ? `${escapeHtml(item.approved_by_name)} (${escapeHtml(new Date(item.approved_at).toLocaleString('id-ID'))})` : 'Belum disetujui'}</div></div>
            </div>
            <h4 style="margin:0 0 10px;color:var(--pln-navy);">Riwayat Aktivitas Surat</h4>
            ${historyLogs.length === 0 ? '<p class="muted-text">Belum ada catatan aktivitas.</p>' : `
              <div class="table-wrap">
                <table>
                  <thead><tr><th>Waktu</th><th>Pengguna</th><th>Aksi</th><th>Keterangan</th></tr></thead>
                  <tbody>
                    ${historyLogs.map((l) => `
                      <tr>
                        <td>${escapeHtml(new Date(l.created_at).toLocaleString('id-ID'))}</td>
                        <td><strong>${escapeHtml(l.username)}</strong></td>
                        <td><span class="badge badge-biasa">${escapeHtml(l.action)}</span></td>
                        <td>${escapeHtml(l.detail)}</td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            `}
          ` : '<div class="empty-state">Surat baru belum disimpan. Riwayat pembuatan, perubahan, dan persetujuan akan tercatat otomatis setelah surat disimpan.</div>'}
        </div>

        <!-- TAB 5: PREVIEW A4 -->
        <div class="doc-tab-panel hidden" data-doc-panel="preview">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px;">
            <span class="muted-text">Pratinjau ukuran penuh sesuai hasil cetak kertas A4.</span>
            <button type="button" id="btn-tab-print" class="btn btn-primary btn-sm">Cetak / Simpan PDF (A4)</button>
          </div>
          <div class="word-preview-canvas" id="sk-live-preview"></div>
        </div>
      </form>
    </div>
  `;

  const formEl = document.getElementById('outgoing-form');
  const previewEl = document.getElementById('sk-live-preview');

  let wordEditor = null;
  let editorBodyHtml = '';
  const buildDraftObject = () => {
    const fd = new FormData(formEl);
    const liveHtml = wordEditor ? wordEditor.getHtml() : editorBodyHtml;
    return {
      ...(item || {}),
      letter_date: fd.get('letter_date') || item?.letter_date || today,
      letter_no: fd.get('letter_no') || item?.letter_no || suggestedNo,
      status: item?.status || 'Menunggu Persetujuan',
      recipient: fd.get('recipient') ?? item?.recipient ?? '',
      recipient_address: fd.get('recipient_address') ?? item?.recipient_address ?? 'Tempat',
      subject: fd.get('subject') ?? item?.subject ?? '',
      priority: fd.get('priority') || item?.priority || 'Biasa',
      attachment_text: fd.get('attachment_text') ?? item?.attachment_text ?? '-',
      body: liveHtml,
      tembusan: fd.get('tembusan') ?? item?.tembusan ?? '',
      ttd_mode: document.getElementById('sk-form-ttd').value || item?.ttd_mode || 'manual',
      cap_mode: document.getElementById('sk-form-ttd').value || item?.cap_mode || 'manual',
      signer_right_title: fd.get('signer_right_title') ?? item?.signer_right_title ?? org.ketua_title ?? 'KETUA',
      signer_right_name: fd.get('signer_right_name') ?? item?.signer_right_name ?? org.ketua_name ?? '',
      signer_right_nip: fd.get('signer_right_nip') ?? item?.signer_right_nip ?? '',
    };
  };

  const refreshLivePreview = () => {
    previewEl.innerHTML = buildOfficialLetterHtml(buildDraftObject(), org);
  };

  wordEditor = createWordEditor({
    containerEl: document.getElementById('sk-word-editor'),
    initialContent: item?.body || '',
    variant: 'letter',
    onChange: (html) => {
      editorBodyHtml = html;
      refreshLivePreview();
    },
  });
  editorBodyHtml = wordEditor.getHtml();
  refreshLivePreview();

  if (isLockedApproved) {
    formEl.querySelectorAll('input, select, textarea').forEach((el) => {
      el.disabled = true;
    });
    const surf = document.querySelector('#sk-word-editor .word-editor-surface');
    if (surf) surf.setAttribute('contenteditable', 'false');
    document.getElementById('btn-editor-revert')?.addEventListener('click', async () => {
      if (!confirm('Kembalikan surat ini ke status Menunggu Persetujuan agar dapat diedit kembali?')) return;
      try {
        const res = await api(`/api/outgoing/${item.id}/status`, {
          method: 'POST',
          body: { status: 'Menunggu Persetujuan' },
        });
        showToast('Status surat dikembalikan ke Menunggu Persetujuan.', 'success');
        openOutgoingEditor(res.item);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  const activateTab = (tabName) => {
    container.querySelectorAll('[data-doc-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.docTab === tabName);
    });
    container.querySelectorAll('[data-doc-panel]').forEach((p) => {
      p.classList.toggle('hidden', p.dataset.docPanel !== tabName);
    });
    if (tabName === 'preview') refreshLivePreview();
  };

  container.querySelectorAll('[data-doc-tab]').forEach((btn) => {
    btn.addEventListener('click', () => activateTab(btn.dataset.docTab));
  });
  container.querySelectorAll('[data-jump-tab]').forEach((btn) => {
    btn.addEventListener('click', () => activateTab(btn.dataset.jumpTab));
  });

  formEl.addEventListener('input', refreshLivePreview);
  formEl.addEventListener('change', refreshLivePreview);

  document.getElementById('btn-back-outgoing').addEventListener('click', () => navigate('outgoing'));
  const triggerPrint = () => {
    document.getElementById('print-sheet-root').innerHTML = buildOfficialLetterHtml(buildDraftObject(), org);
    window.print();
  };
  document.getElementById('btn-editor-print').addEventListener('click', triggerPrint);
  document.getElementById('btn-tab-print').addEventListener('click', triggerPrint);

  const getSelectedInternalUnits = () => Array.from(formEl.querySelectorAll('.rec-unit-checkbox:checked')).map((c) => c.value);
  const syncRecipientModeUI = () => {
    const mode = formEl.querySelector('input[name="recipient_type"]:checked')?.value || 'eksternal';
    const isInternal = mode === 'internal';
    document.getElementById('rec-opt-internal')?.classList.toggle('active', isInternal);
    document.getElementById('rec-opt-eksternal')?.classList.toggle('active', !isInternal);
    document.getElementById('rec-internal-box')?.classList.toggle('hidden', !isInternal);
    const recArea = document.getElementById('sk-form-recipient');
    if (recArea) recArea.readOnly = isInternal;
  };
  const syncInternalRecipientText = () => {
    const checked = Array.from(formEl.querySelectorAll('.rec-unit-checkbox:checked'));
    const recArea = document.getElementById('sk-form-recipient');
    const addrEl = document.getElementById('sk-form-rec-addr');
    if (checked.length === 1) {
      recArea.value = checked[0].dataset.label || checked[0].value;
      if (addrEl) addrEl.value = checked[0].dataset.city || 'Tempat';
    } else if (checked.length > 1) {
      recArea.value = checked.map((c, idx) => `${idx + 1}. ${c.dataset.label || c.value}`).join('\n');
      if (addrEl) addrEl.value = 'Tempat';
    } else {
      recArea.value = '';
    }
    refreshLivePreview();
  };
  formEl.querySelectorAll('input[name="recipient_type"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      syncRecipientModeUI();
      if (radio.value === 'internal') syncInternalRecipientText();
      refreshLivePreview();
    });
  });
  formEl.querySelectorAll('.rec-unit-checkbox').forEach((cb) => {
    cb.addEventListener('change', syncInternalRecipientText);
  });
  document.getElementById('btn-rec-all-dpc')?.addEventListener('click', () => {
    formEl.querySelectorAll('.rec-unit-checkbox').forEach((cb) => {
      cb.checked = cb.value.startsWith('DPC-');
    });
    syncInternalRecipientText();
  });
  document.getElementById('btn-rec-clear')?.addEventListener('click', () => {
    formEl.querySelectorAll('.rec-unit-checkbox').forEach((cb) => { cb.checked = false; });
    syncInternalRecipientText();
  });
  syncRecipientModeUI();

  const regenNumber = async () => {
    const d = document.getElementById('sk-form-date').value;
    const c = document.getElementById('sk-form-class').value;
    const u = document.getElementById('sk-form-unit').value;
    try {
      const next = await api(`/api/outgoing/next-number?letter_date=${encodeURIComponent(d)}&unit_code=${encodeURIComponent(u)}&classification_code=${encodeURIComponent(c)}`);
      document.getElementById('sk-form-no').value = next.letterNo;
      refreshLivePreview();
    } catch {
      // ignore
    }
  };

  if (!isEdit) {
    document.getElementById('btn-gen-no')?.addEventListener('click', regenNumber);
    document.getElementById('sk-form-date').addEventListener('change', regenNumber);
    document.getElementById('sk-form-class').addEventListener('change', regenNumber);

    document.getElementById('tpl-selector')?.addEventListener('change', (e) => {
      const tpl = state.templates.find((t) => String(t.id) === e.target.value);
      if (!tpl) return;
      document.getElementById('sk-form-class').value = tpl.classification_code;
      document.getElementById('sk-form-cat').value = tpl.category;
      document.getElementById('sk-form-subject').value = tpl.default_subject;
      document.getElementById('sk-form-att').value = tpl.default_attachment;
      document.getElementById('sk-form-tembusan').value = tpl.default_tembusan;
      if (tpl.default_priority) {
        document.getElementById('sk-form-priority').value = tpl.default_priority;
      }
      if (tpl.default_recipient) {
        document.getElementById('sk-form-recipient').value = tpl.default_recipient;
      }
      wordEditor.setContent(tpl.body_template);
      regenNumber();
      showToast(`Template "${tpl.name}" diterapkan. Buka tab "Isi Surat" untuk menyunting.`, 'success');
    });
  }

  formEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isLockedApproved) {
      return showToast('Surat sudah disetujui dan terkunci. Kembalikan ACC via Super Admin untuk mengedit.', 'error');
    }
    const bodyHtml = wordEditor.getHtml();
    const plainCheck = bodyHtml.replace(/<[^>]+>/g, '').trim();
    if (!plainCheck) {
      activateTab('body');
      return showToast('Isi surat wajib diisi di tab Isi Surat.', 'error');
    }

    const recType = formEl.querySelector('input[name="recipient_type"]:checked')?.value || 'eksternal';
    const selectedUnits = getSelectedInternalUnits();
    if (recType === 'internal' && selectedUnits.length === 0) {
      activateTab('meta');
      return showToast('Pilih minimal satu Ketua DPD / Ketua DPC tujuan pada menu Penerima Internal.', 'error');
    }

    const formData = new FormData(e.target);
    formData.set('recipient_type', recType);
    formData.set('recipient_units', JSON.stringify(selectedUnits));
    formData.set('body', bodyHtml);
    const ttdMode = document.getElementById('sk-form-ttd').value || 'manual';
    formData.set('ttd_mode', ttdMode);
    formData.set('cap_mode', ttdMode);

    if (!formData.get('attachment') || formData.get('attachment').size === 0) {
      formData.delete('attachment');
    }
    try {
      await api(isEdit ? `/api/outgoing/${item.id}` : '/api/outgoing', {
        method: isEdit ? 'PUT' : 'POST',
        body: formData,
        isMultipart: true,
      });
      showToast(isEdit ? 'Surat keluar diperbarui.' : 'Surat keluar berhasil dibuat.', 'success');
      navigate('outgoing');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function formatLetterBodyHtml(bodyText) {
  const raw = String(bodyText || '');
  if (/<(p|ol|ul|table|div|br|b|strong|i|em|u|s|hr)\b/i.test(raw)) {
    return sanitizeRichHtml(raw);
  }
  const lines = raw.split(/\r?\n/);
  let html = '';
  let inList = false;
  let inKv = false;

  const closeOpenBlocks = () => {
    if (inList) {
      html += '</ol>';
      inList = false;
    }
    if (inKv) {
      html += '</table>';
      inKv = false;
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const listMatch = trimmed.match(/^(\d+)\.\s+(.*)$/);
    const kvMatch = !listMatch && trimmed.match(/^([A-Za-z0-9 /().,-]{2,28}?)\s*:\s+(.+)$/);

    if (listMatch) {
      if (inKv) {
        html += '</table>';
        inKv = false;
      }
      if (!inList) {
        html += '<ol class="letter-body-list">';
        inList = true;
      }
      html += `<li>${escapeHtml(listMatch[2])}</li>`;
    } else if (kvMatch) {
      if (inList) {
        html += '</ol>';
        inList = false;
      }
      if (!inKv) {
        html += '<table class="letter-kv-table" style="margin-left: 1.25cm;">';
        inKv = true;
      }
      html += `<tr><td class="kv-label">${escapeHtml(kvMatch[1].trim())}</td><td class="kv-colon">:</td><td>${escapeHtml(kvMatch[2].trim())}</td></tr>`;
    } else {
      closeOpenBlocks();
      if (trimmed) {
        html += `<p>${escapeHtml(trimmed)}</p>`;
      }
    }
  }
  closeOpenBlocks();
  return html;
}

function buildSpPlnLogoSvg() {
  return `
    <svg viewBox="0 0 100 100" width="72" height="72" aria-label="Logo SP PLN">
      <circle cx="50" cy="50" r="46" fill="#2e1a7a" stroke="#1e1b4b" stroke-width="2" />
      <circle cx="50" cy="50" r="32" fill="#fff" />
      <defs>
        <path id="spTopArc" d="M 14,50 A 36,36 0 1,1 86,50" />
        <path id="spBotArc" d="M 14,52 A 36,36 0 1,0 86,52" />
      </defs>
      <text fill="#ffffff" font-size="8.2" font-weight="bold" font-family="Arial, sans-serif" letter-spacing="0.6">
        <textPath href="#spTopArc" startOffset="50%" text-anchor="middle">SERIKAT PEKERJA</textPath>
      </text>
      <text fill="#ffffff" font-size="7.4" font-weight="bold" font-family="Arial, sans-serif" letter-spacing="0.4">
        <textPath href="#spBotArc" startOffset="50%" text-anchor="middle">PT PLN (PERSERO)</textPath>
      </text>
      <circle cx="50" cy="50" r="24" fill="#facc15" />
      <path d="M54 27L39 51h10l-3 22 17-26H52l2-20z" fill="#dc2626" />
      <rect x="28" y="45" width="44" height="3" fill="#0028d4" opacity="0.7" />
      <rect x="28" y="51" width="44" height="3" fill="#0028d4" opacity="0.7" />
    </svg>
  `;
}

function buildDynamicStampSvg(org) {
  const unitText = (org.unit_name || org.unit_code || 'SP PLN').toUpperCase();
  const levelShort = (org.org_level || '').includes('CABANG')
    ? 'DPC'
    : (org.org_level || '').includes('DAERAH')
      ? 'DPD'
      : 'DPP';
  const words = unitText.split(/\s+/).slice(0, 2);

  return `
    <svg viewBox="0 0 120 120" width="96" height="96" aria-label="Cap Organisasi SP PLN">
      <circle cx="60" cy="60" r="54" fill="none" stroke="#1d4ed8" stroke-width="2.5" />
      <circle cx="60" cy="60" r="37" fill="none" stroke="#1d4ed8" stroke-width="1.5" />
      <defs>
        <path id="stampTop" d="M 16,60 A 44,44 0 1,1 104,60" />
        <path id="stampBot" d="M 15,62 A 45,45 0 1,0 105,62" />
      </defs>
      <text fill="#1d4ed8" font-size="9" font-weight="bold" font-family="Arial, sans-serif" letter-spacing="0.8">
        <textPath href="#stampTop" startOffset="50%" text-anchor="middle">SERIKAT PEKERJA</textPath>
      </text>
      <text fill="#1d4ed8" font-size="8.2" font-weight="bold" font-family="Arial, sans-serif" letter-spacing="0.5">
        <textPath href="#stampBot" startOffset="50%" text-anchor="middle">PT PLN (PERSERO)</textPath>
      </text>
      <text x="60" y="52" text-anchor="middle" fill="#1d4ed8" font-size="11" font-weight="bold" font-family="Arial, sans-serif">${escapeHtml(levelShort)}</text>
      <text x="60" y="65" text-anchor="middle" fill="#1d4ed8" font-size="9.5" font-weight="bold" font-family="Arial, sans-serif">${escapeHtml(words[0] || '')}</text>
      <text x="60" y="77" text-anchor="middle" fill="#1d4ed8" font-size="8.5" font-weight="bold" font-family="Arial, sans-serif">${escapeHtml(words[1] || '')}</text>
    </svg>
  `;
}

function buildIndonesiaMapWatermarkSvg() {
  return `
    <svg viewBox="0 0 600 160" width="420" height="110" fill="#cbd5e1">
      <path d="M28,55 Q52,32 84,58 L122,95 Q138,108 118,116 L75,92 Z" />
      <path d="M135,112 L225,120 L248,132 L145,128 Z" />
      <path d="M180,45 Q225,25 255,55 Q268,88 228,96 Q188,92 175,68 Z" />
      <path d="M288,52 Q315,36 334,58 Q322,82 332,96 L308,104 Q295,78 288,52 Z" />
      <path d="M262,126 L360,130 L364,142 L262,138 Z" />
      <path d="M405,65 Q430,52 442,74 Q428,95 405,86 Z" />
      <path d="M475,78 Q535,60 578,88 L576,125 Q528,118 485,102 Z" />
    </svg>
  `;
}

function renderSignerBlock(title, name, nip, { isPrimary, isApproved, item }) {
  const showQr = isPrimary && isApproved && item.ttd_mode === 'digital';
  let visualHtml = '';
  if (showQr) {
    const token = item.digital_sign_token || `DRAFT-${item.letter_no || item.notulen_no || 'SPPLN'}`;
    const verifyUrl = `${window.location.origin}/verify?token=${encodeURIComponent(token)}`;
    visualHtml = `<div class="sig-qr-wrap">${renderQrSvg(verifyUrl, 64)}</div>`;
  }

  return `
    <div class="sig-box">
      <div class="sig-title">${escapeHtml(title || '')}</div>
      <div class="sig-visual-area${showQr ? ' is-digital' : ''}">
        ${visualHtml}
      </div>
      <div class="sig-name">${escapeHtml(name || '')}</div>
      ${nip ? `<div>${escapeHtml(nip)}</div>` : ''}
    </div>
  `;
}

function buildOfficialLetterHtml(item, org) {
  const isApproved = ['Disetujui', 'Terkirim', 'Diarsipkan'].includes(item.status);
  const formattedNo = item.letter_no.replace(/^(\d+)\//, '$1 /');

  const contactParts = [];
  if (org.phone) contactParts.push(`Telp: ${org.phone}`);
  if (org.email) contactParts.push(`Email: ${org.email}`);
  if (org.website) contactParts.push(`Web: ${org.website}`);

  return `
    <div class="letter-paper">
      <div class="kop-header-wrap">
        <div class="kop-header">
          <img class="kop-bg-img" src="/assets/kop-bg.png" alt="Kop Surat SP PLN" />
          <div class="kop-flag-spacer" aria-hidden="true"></div>
          <div class="kop-text">
            <div class="kop-org-level">${escapeHtml(org.org_level || 'DEWAN PIMPINAN CABANG')}</div>
            <div class="kop-org-name">${escapeHtml(org.org_name || 'SERIKAT PEKERJA PT PLN (PERSERO)')}</div>
            ${org.unit_name ? `<div class="kop-unit-name">${escapeHtml(org.unit_name)}</div>` : ''}
            <div class="kop-org-contact">
              Sekretariat : ${escapeHtml(org.address || '')}
              ${contactParts.length > 0 ? `<br />${escapeHtml(contactParts.join(' | '))}` : ''}
            </div>
          </div>
          <div class="kop-logo-right">
            <img src="${org.logo_right_file_id ? `/api/files/${org.logo_right_file_id}` : '/assets/logo-sp-pln.png'}" alt="Logo SP PLN" />
          </div>
        </div>
      </div>

      <div class="letter-top-grid">
        <table class="letter-meta-table">
          <tr><td style="width:76px;">Nomor</td><td style="width:12px;">:</td><td>${escapeHtml(formattedNo)}</td></tr>
          <tr><td>Lampiran</td><td>:</td><td>${escapeHtml(item.attachment_text || '-')}</td></tr>
          <tr><td>Sifat</td><td>:</td><td>${escapeHtml(item.priority)}</td></tr>
          <tr><td>Perihal</td><td>:</td><td><strong>${escapeHtml(item.subject)}</strong></td></tr>
        </table>

        <div class="letter-right-col">
          <div class="letter-date-row">
            ${escapeHtml(org.city || 'Pekanbaru')}, ${escapeHtml(formatDateId(item.letter_date))}
          </div>
          <div class="letter-recipient">
            Kepada Yth.<br /><br />
            <div>${escapeHtml(item.recipient).replace(/\r?\n/g, '<br />')}</div>
            <div style="margin-top:6px;">
              ${item.recipient_address && item.recipient_address.toLowerCase() !== 'tempat'
                ? `di ${escapeHtml(item.recipient_address)}`
                : 'Di Tempat'}
            </div>
          </div>
        </div>
      </div>

      <div class="letter-body-content">${formatLetterBodyHtml(item.body)}</div>

      <div class="letter-signatures single">
        ${renderSignerBlock(item.signer_right_title || org.ketua_title || 'KETUA', item.signer_right_name || org.ketua_name, item.signer_right_nip ?? org.ketua_nip, { isPrimary: true, isApproved, item, org })}
      </div>

      ${item.tembusan ? `
        <div class="letter-tembusan"><strong>Tembusan Yth.:</strong><br />${escapeHtml(item.tembusan)}</div>
      ` : ''}
    </div>
  `;
}

async function openOutgoingPrintModal(id) {
  let { item, org } = await api(`/api/outgoing/${id}`);
  const activeOrg = org || state.org || {};
  const isApproved = ['Disetujui', 'Terkirim', 'Diarsipkan'].includes(item.status);
  const canAdjustSign = state.user.role === 'pimpinan' && state.user.unit_code === item.unit_code;

  const renderModalContent = () => {
    const letterHtml = buildOfficialLetterHtml(item, activeOrg);
    return `
      <div class="sign-control-bar">
        <div class="sign-control-group">
          <div>Status: ${badgeStatus(item.status)}</div>
          ${isApproved ? `
            <label>
              Mode TTD:
              <select id="preview-ttd-mode" ${canAdjustSign ? '' : 'disabled'}>
                <option value="manual" ${item.ttd_mode === 'manual' ? 'selected' : ''}>TTD Basah</option>
                <option value="digital" ${item.ttd_mode === 'digital' ? 'selected' : ''}>TTD Digital</option>
              </select>
            </label>
          ` : `
            <span class="muted-text">Mode TTD (TTD Basah / TTD Digital) baru dapat dipilih setelah surat <strong>Disetujui</strong>.</span>
          `}
        </div>
        <div class="table-actions">
          ${item.file_id ? `<a href="/api/files/${item.file_id}" target="_blank" class="btn btn-secondary btn-sm">Lampiran (${escapeHtml(item.file_name)})</a>` : ''}
          <button type="button" id="btn-trigger-print" class="btn btn-primary btn-sm">Cetak / Simpan PDF (A4)</button>
        </div>
      </div>
      <div id="preview-letter-container">${letterHtml}</div>
    `;
  };

  openModal(`Preview Surat Resmi — ${item.letter_no}`, renderModalContent(), { wide: true });

  const bindPreviewEvents = () => {
    document.getElementById('btn-trigger-print').addEventListener('click', () => {
      document.getElementById('print-sheet-root').innerHTML = buildOfficialLetterHtml(item, activeOrg);
      window.print();
    });

    const ttdSel = document.getElementById('preview-ttd-mode');
    if (ttdSel && canAdjustSign) {
      ttdSel.addEventListener('change', async () => {
        try {
          const res = await api(`/api/outgoing/${item.id}/signature-options`, {
            method: 'POST',
            body: { ttd_mode: ttdSel.value, cap_mode: ttdSel.value },
          });
          item = res.item;
          document.getElementById('preview-letter-container').innerHTML = buildOfficialLetterHtml(item, activeOrg);
          showToast('Mode TTD surat diperbarui.', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }
  };

  bindPreviewEvents();
}

/* ==================== NOTULEN RAPAT (MINUTES OF MEETING) ==================== */
async function renderNotulen(container) {
  const f = state.filters.notulen;
  const params = new URLSearchParams();
  if (f.q) params.set('q', f.q);
  if (f.status) params.set('status', f.status);

  const res = await api(`/api/notulen?${params.toString()}`);
  const items = res.items || [];

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">Daftar Notulen Rapat (${items.length})</h3>
        <div class="table-actions">
          <a class="btn btn-secondary btn-sm" href="/api/notulen/export?${params.toString()}" target="_blank">Ekspor CSV</a>
          <button id="btn-new-notulen" class="btn btn-primary btn-sm">+ Buat Notulen Rapat</button>
        </div>
      </div>

      <div class="toolbar">
        <input id="not-search" class="search-input" type="search" placeholder="Cari nomor, judul rapat, agenda, atau tempat..." value="${escapeHtml(f.q)}" />
        <select id="not-status">
          <option value="">Semua Status</option>
          ${['Draft', 'Menunggu Persetujuan', 'Disetujui', 'Diarsipkan'].map((s) =>
            `<option value="${s}" ${f.status === s ? 'selected' : ''}>${s}</option>`
          ).join('')}
        </select>
        <button id="not-apply" class="btn btn-secondary btn-sm">Terapkan Filter</button>
      </div>

      ${items.length === 0 ? '<div class="empty-state">Belum ada notulen rapat sesuai filter.</div>' : `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>No. & Judul Rapat</th>
                <th>Tanggal, Waktu & Tempat</th>
                <th>Agenda & Presenter</th>
                <th>Dokumentasi</th>
                <th>Status</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              ${items.map((r) => {
                const isNotApproved = ['Disetujui', 'Diarsipkan'].includes(r.status);
                const canDelNot = isNotApproved
                  ? state.user.role === 'super_admin'
                  : (state.user.role === 'admin' || state.user.role === 'pimpinan' || state.user.role === 'super_admin');
                return `
                <tr>
                  <td><strong>${escapeHtml(r.meeting_title)}</strong><br><span class="muted-text">${escapeHtml(r.notulen_no)}</span></td>
                  <td>${escapeHtml(formatDateId(r.meeting_date))}<br><span class="muted-text">${escapeHtml(r.meeting_time)} • ${escapeHtml(r.meeting_place)}</span></td>
                  <td><strong>${escapeHtml(r.agenda)}</strong><br><span class="muted-text">Presenter: ${escapeHtml(r.presenter)}</span></td>
                  <td>${r.photo_count > 0 ? `<span class="badge badge-diproses">${r.photo_count} Foto</span>` : '<span class="muted-text">-</span>'}</td>
                  <td>${badgeStatus(r.status)}</td>
                  <td>
                    <div class="table-actions">
                      <button class="btn btn-primary btn-sm" data-not-action="print" data-id="${r.id}">Preview / Cetak</button>
                      ${!isNotApproved ? `<button class="btn btn-secondary btn-sm" data-not-action="edit" data-id="${r.id}">Edit</button>` : ''}
                      ${isNotApproved && state.user.role === 'super_admin' ? `<button class="btn btn-secondary btn-sm" data-not-action="revert" data-id="${r.id}">Kembalikan ACC</button>` : ''}
                      ${r.status === 'Draft' ? `<button class="btn btn-secondary btn-sm" data-not-action="submit" data-id="${r.id}">Ajukan ACC</button>` : ''}
                      ${(r.status === 'Menunggu Persetujuan' || r.status === 'Draft') && state.user.role === 'pimpinan' && state.user.unit_code === r.unit_code
                        ? `<button class="btn btn-success btn-sm" data-not-action="approve" data-id="${r.id}">Setujui</button>` : ''}
                      ${canDelNot ? `<button class="btn btn-danger btn-sm" data-not-action="delete" data-id="${r.id}">Hapus</button>` : ''}
                    </div>
                  </td>
                </tr>
              `; }).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;

  document.getElementById('btn-new-notulen').addEventListener('click', () => openNotulenEditor());
  const applyFilter = () => {
    state.filters.notulen.q = document.getElementById('not-search').value.trim();
    state.filters.notulen.status = document.getElementById('not-status').value;
    renderNotulen(container);
  };
  document.getElementById('not-apply').addEventListener('click', applyFilter);
  document.getElementById('not-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') applyFilter();
  });

  container.querySelectorAll('[data-not-action]').forEach((btn) => {
    const id = Number(btn.dataset.id);
    const act = btn.dataset.notAction;
    btn.addEventListener('click', async () => {
      try {
        if (act === 'print') {
          await openNotulenPrintModal(id);
        } else if (act === 'edit') {
          const detail = await api(`/api/notulen/${id}`);
          openNotulenEditor(detail.item, detail.photos || []);
        } else if (act === 'submit') {
          await api(`/api/notulen/${id}/status`, { method: 'POST', body: { status: 'Menunggu Persetujuan' } });
          showToast('Notulen diajukan untuk persetujuan.', 'success');
          renderNotulen(container);
        } else if (act === 'approve') {
          const detail = await api(`/api/notulen/${id}`);
          openApproveNotulenModal(detail.item, container);
        } else if (act === 'revert') {
          if (!confirm('Kembalikan notulen ini ke status Menunggu Persetujuan agar bisa diedit kembali?')) return;
          await api(`/api/notulen/${id}/status`, { method: 'POST', body: { status: 'Menunggu Persetujuan' } });
          showToast('Status notulen dikembalikan ke Menunggu Persetujuan.', 'success');
          renderNotulen(container);
        } else if (act === 'delete') {
          if (!confirm('Hapus notulen rapat ini?')) return;
          await api(`/api/notulen/${id}`, { method: 'DELETE' });
          showToast('Notulen rapat dihapus.', 'success');
          renderNotulen(container);
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function openApproveNotulenModal(item, container) {
  openModal(`Persetujuan Notulen — ${item.notulen_no}`, `
    <form id="not-approve-form">
      <div class="alert alert-info">
        <strong>Rapat:</strong> ${escapeHtml(item.meeting_title)}<br />
        <strong>Agenda:</strong> ${escapeHtml(item.agenda)}
      </div>
      <p class="muted-text" style="margin-bottom:14px;">
        Setelah notulen disetujui, silakan pilih mode pengesahan: <strong>TTD Basah</strong> atau <strong>TTD Digital</strong>.
      </p>
      <div class="form-group">
        <label>Mode TTD Ketua</label>
        <select name="ttd_mode">
          <option value="manual" ${item.ttd_mode === 'manual' ? 'selected' : ''}>TTD Basah</option>
          <option value="digital" ${item.ttd_mode === 'digital' ? 'selected' : ''}>TTD Digital</option>
        </select>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="modal-cancel">Batal</button>
        <button type="submit" class="btn btn-success">Setujui Notulen Ini</button>
      </div>
    </form>
  `);

  document.getElementById('modal-cancel').addEventListener('click', closeModal);
  document.getElementById('not-approve-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const mode = fd.get('ttd_mode');
    try {
      await api(`/api/notulen/${item.id}/status`, {
        method: 'POST',
        body: { status: 'Disetujui', ttd_mode: mode, cap_mode: mode },
      });
      closeModal();
      showToast('Notulen rapat disetujui.', 'success');
      renderNotulen(container);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

async function openNotulenEditor(item = null, photos = []) {
  const isEdit = Boolean(item);
  const today = new Date().toISOString().slice(0, 10);
  const org = state.org || {};
  const isApprovedStatus = (st) => ['Disetujui', 'Diarsipkan'].includes(st);

  let historyLogs = [];
  if (isEdit) {
    try {
      const logRes = await api(`/api/audit-logs?entity_type=notulen_rapat&entity_id=${item.id}&limit=50`);
      historyLogs = logRes.items || [];
    } catch {
      historyLogs = [];
    }
  }

  const container = document.getElementById('page-content');
  document.getElementById('page-title').textContent = isEdit ? `Edit Notulen Rapat — ${item.notulen_no}` : 'Buat Notulen Rapat Baru';
  document.getElementById('page-subtitle').textContent = 'Gunakan tab khusus di bawah untuk mengisi info rapat, mengetik pembahasan, lampiran foto, dan pratinjau A4';

  let currentPhotos = [...photos];

  container.innerHTML = `
    <div class="editor-topbar">
      <div class="editor-topbar-left">
        <button type="button" id="btn-back-notulen" class="btn btn-secondary btn-sm">← Kembali</button>
        <strong>${isEdit ? escapeHtml(item.notulen_no) : 'Notulen Baru'}</strong>
        ${isEdit ? badgeStatus(item.status) : '<span class="badge badge-draft">Draft Baru</span>'}
      </div>
      <div class="editor-topbar-right">
        <button type="button" id="btn-not-editor-print" class="btn btn-secondary btn-sm">Cetak / Simpan PDF (A4)</button>
        <button type="submit" form="notulen-form" class="btn btn-primary btn-sm">${isEdit ? 'Simpan Perubahan' : 'Simpan Notulen'}</button>
      </div>
    </div>

    <div class="doc-tab-shell">
      <div class="doc-tab-bar" role="tablist">
        <button type="button" class="doc-tab-btn active" data-not-tab="meta">
          <span class="doc-tab-icon">📋</span> Info Rapat
        </button>
        <button type="button" class="doc-tab-btn" data-not-tab="body">
          <span class="doc-tab-icon">📄</span> Isi Notulen
        </button>
        <button type="button" class="doc-tab-btn" data-not-tab="photos">
          <span class="doc-tab-icon">📎</span> Dokumentasi Foto
        </button>
        <button type="button" class="doc-tab-btn" data-not-tab="history">
          <span class="doc-tab-icon">🕒</span> Riwayat Catatan
        </button>
        <button type="button" class="doc-tab-btn" data-not-tab="preview">
          <span class="doc-tab-icon">👁</span> Preview A4
        </button>
      </div>

      <form id="notulen-form">
        <div class="doc-tab-panel" data-not-panel="meta">
          <div class="form-grid-2">
            <div class="form-group">
              <label>Judul Rapat (Kiri Atas Tabel) *</label>
              <input name="meeting_title" required value="${escapeHtml(item?.meeting_title || 'RAPAT KERJA')}" placeholder="Mis. RAPAT KERJA / RAPAT KOORDINASI" />
            </div>
            <div class="form-group">
              <label>Persetujuan Notulen</label>
              <div style="padding:8px 12px;border-radius:8px;background:#f8fafc;border:1px solid #dbe3ec;font-size:12.5px;color:#334155;">
                Wajib di-approve oleh <strong>Ketua ${escapeHtml(org.short_label || state.user?.unit_code || '')}</strong> untuk terbit
              </div>
            </div>
          </div>

          <div class="form-grid-3">
            <div class="form-group">
              <label>Date (Tanggal Rapat) *</label>
              <input name="meeting_date" type="date" required value="${escapeHtml(item?.meeting_date || today)}" />
            </div>
            <div class="form-group">
              <label>Time (Waktu) *</label>
              <input name="meeting_time" required value="${escapeHtml(item?.meeting_time || '09.00 WIB – selesai')}" placeholder="09.00 WIB – selesai" />
            </div>
            <div class="form-group">
              <label>Place (Tempat) *</label>
              <input name="meeting_place" required value="${escapeHtml(item?.meeting_place || '')}" placeholder="Mis. Kantor UID Ruangan BINTAN" />
            </div>
          </div>

          <div class="form-grid-2">
            <div class="form-group">
              <label>Attendees (1 peserta/jabatan per baris) *</label>
              <textarea name="attendees" rows="4" required placeholder="Ketua DPD SP PLN UID Riau dan Kepri&#10;Sekretaris DPD SP PLN UID Riau dan Kepri">${escapeHtml(item?.attendees || '')}</textarea>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;">
              <div class="form-group" style="margin-bottom:4px;">
                <label>Note taker (Notulis) *</label>
                <input name="note_taker" required value="${escapeHtml(item?.note_taker || 'Biro Kesekretariatan')}" />
              </div>
              <div class="form-group" style="margin-bottom:4px;">
                <label>Presenter *</label>
                <input name="presenter" required value="${escapeHtml(item?.presenter || 'Sekretaris dan Wakil Sekretaris')}" />
              </div>
            </div>
          </div>

          <div class="form-grid-2">
            <div class="form-group">
              <label>Agenda *</label>
              <input name="agenda" required value="${escapeHtml(item?.agenda || '')}" placeholder="Mis. Rapat Kerja Daerah SP PLN UID Riau dan Kepri" />
            </div>
            <div class="form-group">
              <label>Mode TTD (Aktif setelah disetujui Ketua)</label>
              <select name="ttd_mode" id="not-form-ttd" ${isApprovedStatus(item?.status) && state.user.role === 'pimpinan' && state.user.unit_code === item?.unit_code ? '' : 'disabled'}>
                <option value="manual" ${(item?.ttd_mode || 'manual') === 'manual' ? 'selected' : ''}>TTD Basah</option>
                <option value="digital" ${item?.ttd_mode === 'digital' ? 'selected' : ''}>TTD Digital</option>
              </select>
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;">
            <button type="button" class="btn btn-primary" data-not-jump="body">Lanjut Mengetik Isi Notulen →</button>
          </div>
        </div>

        <div class="doc-tab-panel hidden" data-not-panel="body">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
            <span class="muted-text">Area pengetikan pembahasan (Discussion) skala A4 dengan toolbar format dan penggaris MS Word.</span>
            <button type="button" class="btn btn-secondary btn-sm" data-not-jump="preview">Lihat Preview Hasil (A4) →</button>
          </div>
          <div class="word-page-canvas-wrap">
            <div class="word-page-shell notulen-shell" id="not-word-editor"></div>
          </div>
        </div>

        <div class="doc-tab-panel hidden" data-not-panel="photos">
          <div class="form-group">
            <label>Upload Foto Dokumentasi Rapat — Halaman 2 (Bisa pilih lebih dari 1 foto PNG/JPG)</label>
            <input name="photos" id="not-form-photos" type="file" multiple accept=".png,.jpg,.jpeg,.webp" />
          </div>
          ${currentPhotos.length > 0 ? `
            <div class="notulen-thumb-grid" id="notulen-existing-photos">
              ${currentPhotos.map((p) => `
                <div class="notulen-thumb-card" data-photo-card="${p.id}">
                  <img src="/api/files/${p.file_id}" alt="${escapeHtml(p.file_name)}" />
                  <button type="button" class="btn btn-danger btn-sm btn-block" data-del-photo="${p.id}">Hapus Foto</button>
                </div>
              `).join('')}
            </div>
          ` : '<p class="muted-text">Belum ada foto dokumentasi terunggah.</p>'}
        </div>

        <div class="doc-tab-panel hidden" data-not-panel="history">
          ${isEdit ? `
            <div class="detail-grid" style="margin-bottom:16px;">
              <div class="detail-item"><label>Nomor Notulen</label><div>${escapeHtml(item.notulen_no)}</div></div>
              <div class="detail-item"><label>Status Saat Ini</label><div>${badgeStatus(item.status)}</div></div>
              <div class="detail-item"><label>Dibuat Oleh</label><div>${escapeHtml(item.created_by_name || '-')} (${escapeHtml(new Date(item.created_at).toLocaleString('id-ID'))})</div></div>
              <div class="detail-item"><label>Disetujui Oleh</label><div>${item.approved_by_name ? `${escapeHtml(item.approved_by_name)} (${escapeHtml(new Date(item.approved_at).toLocaleString('id-ID'))})` : 'Belum disetujui'}</div></div>
            </div>
            <h4 style="margin:0 0 10px;color:var(--pln-navy);">Riwayat Aktivitas Notulen</h4>
            ${historyLogs.length === 0 ? '<p class="muted-text">Belum ada catatan aktivitas.</p>' : `
              <div class="table-wrap">
                <table>
                  <thead><tr><th>Waktu</th><th>Pengguna</th><th>Aksi</th><th>Keterangan</th></tr></thead>
                  <tbody>
                    ${historyLogs.map((l) => `
                      <tr>
                        <td>${escapeHtml(new Date(l.created_at).toLocaleString('id-ID'))}</td>
                        <td><strong>${escapeHtml(l.username)}</strong></td>
                        <td><span class="badge badge-biasa">${escapeHtml(l.action)}</span></td>
                        <td>${escapeHtml(l.detail)}</td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            `}
          ` : '<div class="empty-state">Notulen baru belum disimpan. Riwayat catatan akan muncul setelah notulen disimpan.</div>'}
        </div>

        <div class="doc-tab-panel hidden" data-not-panel="preview">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px;">
            <span class="muted-text">Pratinjau Notulen Rapat (Halaman 1 &amp; Halaman 2 Foto Dokumentasi).</span>
            <button type="button" id="btn-not-tab-print" class="btn btn-primary btn-sm">Cetak / Simpan PDF (A4)</button>
          </div>
          <div class="word-preview-canvas" id="not-live-preview"></div>
        </div>
      </form>
    </div>
  `;

  const formEl = document.getElementById('notulen-form');
  const previewEl = document.getElementById('not-live-preview');
  let wordEditor = null;
  let discussionHtml = '';

  const buildDraftNotulen = () => {
    const fd = new FormData(formEl);
    const ttdMode = document.getElementById('not-form-ttd').value || 'manual';
    const liveDisc = wordEditor ? wordEditor.getHtml() : discussionHtml;
    return {
      ...(item || {}),
      meeting_title: fd.get('meeting_title') || 'RAPAT KERJA',
      meeting_date: fd.get('meeting_date') || today,
      meeting_time: fd.get('meeting_time') || '',
      meeting_place: fd.get('meeting_place') || '',
      attendees: fd.get('attendees') || '',
      note_taker: fd.get('note_taker') || '',
      presenter: fd.get('presenter') || '',
      agenda: fd.get('agenda') || '',
      discussion: liveDisc,
      status: item?.status || 'Menunggu Persetujuan',
      ttd_mode: ttdMode,
      cap_mode: ttdMode,
    };
  };

  const refreshNotPreview = () => {
    previewEl.innerHTML = buildNotulenHtml(buildDraftNotulen(), currentPhotos, org);
  };

  wordEditor = createWordEditor({
    containerEl: document.getElementById('not-word-editor'),
    initialContent: item?.discussion || '',
    variant: 'notulen',
    onChange: (html) => {
      discussionHtml = html;
      refreshNotPreview();
    },
  });
  discussionHtml = wordEditor.getHtml();
  refreshNotPreview();

  const activateNotTab = (tabName) => {
    container.querySelectorAll('[data-not-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.notTab === tabName);
    });
    container.querySelectorAll('[data-not-panel]').forEach((p) => {
      p.classList.toggle('hidden', p.dataset.notPanel !== tabName);
    });
    if (tabName === 'preview') refreshNotPreview();
  };

  container.querySelectorAll('[data-not-tab]').forEach((btn) => {
    btn.addEventListener('click', () => activateNotTab(btn.dataset.notTab));
  });
  container.querySelectorAll('[data-not-jump]').forEach((btn) => {
    btn.addEventListener('click', () => activateNotTab(btn.dataset.notJump));
  });

  formEl.addEventListener('input', refreshNotPreview);
  formEl.addEventListener('change', refreshNotPreview);

  document.getElementById('btn-back-notulen').addEventListener('click', () => navigate('notulen'));
  const triggerNotPrint = () => {
    document.getElementById('print-sheet-root').innerHTML = buildNotulenHtml(buildDraftNotulen(), currentPhotos, org);
    window.print();
  };
  document.getElementById('btn-not-editor-print').addEventListener('click', triggerNotPrint);
  document.getElementById('btn-not-tab-print').addEventListener('click', triggerNotPrint);

  if (isEdit) {
    document.querySelectorAll('[data-del-photo]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const photoId = Number(btn.dataset.delPhoto);
        try {
          await api(`/api/notulen/${item.id}/photos/${photoId}`, { method: 'DELETE' });
          document.querySelector(`[data-photo-card="${photoId}"]`)?.remove();
          currentPhotos = currentPhotos.filter((p) => p.id !== photoId);
          refreshNotPreview();
          showToast('Foto dokumentasi dihapus.', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  formEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isLockedApproved) {
      return showToast('Surat sudah disetujui dan terkunci. Kembalikan ACC via Super Admin untuk mengedit.', 'error');
    }
    const discHtml = wordEditor.getHtml();
    if (!discHtml.replace(/<[^>]+>/g, '').trim()) {
      activateNotTab('body');
      return showToast('Pembahasan (Discussion) wajib diisi di tab Isi Notulen.', 'error');
    }

    const formData = new FormData();
    for (const el of formEl.elements) {
      if (!el.name) continue;
      if (el.type === 'file') {
        for (const f of el.files) {
          formData.append('photos', f);
        }
      } else {
        formData.append(el.name, el.value);
      }
    }
    formData.set('discussion', discHtml);
    const ttdMode = document.getElementById('not-form-ttd').value || 'manual';
    formData.set('ttd_mode', ttdMode);
    formData.set('cap_mode', ttdMode);

    try {
      await api(isEdit ? `/api/notulen/${item.id}` : '/api/notulen', {
        method: isEdit ? 'PUT' : 'POST',
        body: formData,
        isMultipart: true,
      });
      showToast(isEdit ? 'Notulen rapat diperbarui.' : 'Notulen rapat berhasil disimpan.', 'success');
      navigate('notulen');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function formatDiscussionHtml(text) {
  const raw = String(text || '');
  if (/<(p|ol|ul|table|div|br|b|strong|i|em|u|s|hr)\b/i.test(raw)) {
    return sanitizeRichHtml(raw);
  }
  const lines = raw.split(/\r?\n/);
  const items = [];
  let current = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const mainMatch = trimmed.match(/^(\d+)\.\s+(.*)$/);
    if (mainMatch) {
      current = { text: mainMatch[2], subItems: [], tailLines: [] };
      items.push(current);
      continue;
    }

    const subMatch = trimmed.match(/^([a-z])\.\s+(.*)$/);
    if (subMatch && current) {
      current.subItems.push(subMatch[2]);
      continue;
    }

    if (current) {
      current.tailLines.push(trimmed);
    } else {
      items.push({ text: trimmed, subItems: [], tailLines: [] });
    }
  }

  if (items.length === 0) return '';
  return `
    <ol class="notulen-discussion-list">
      ${items.map((it) => `
        <li>
          ${escapeHtml(it.text)}
          ${it.subItems.length > 0 ? `
            <ol class="notulen-sublist">
              ${it.subItems.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}
            </ol>
          ` : ''}
          ${it.tailLines.map((t) => `<div class="notulen-note-line">${escapeHtml(t)}</div>`).join('')}
        </li>
      `).join('')}
    </ol>
  `;
}

function buildNotulenHtml(item, photos, org) {
  const attendeeLines = String(item.attendees || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-•]\s*/, '').trim())
    .filter(Boolean);

  const isApproved = ['Disetujui', 'Diarsipkan'].includes(item.status);
  const showApprovalFooter = isApproved && (item.ttd_mode === 'digital' || item.cap_mode === 'digital');

  const page1Html = `
    <div class="notulen-paper">
      <table class="notulen-table">
        <colgroup>
          <col style="width: 112px;" />
          <col />
          <col style="width: 108px;" />
          <col style="width: 245px;" />
        </colgroup>
        <tr>
          <td colspan="2" rowspan="3" class="notulen-title-cell">${escapeHtml(item.meeting_title)}</td>
          <td class="notulen-label">Date</td>
          <td class="notulen-val-bold">${escapeHtml(formatDateId(item.meeting_date))}</td>
        </tr>
        <tr>
          <td class="notulen-label">Time</td>
          <td class="notulen-val-bold">${escapeHtml(item.meeting_time)}</td>
        </tr>
        <tr>
          <td class="notulen-label">Place</td>
          <td class="notulen-val-bold">${escapeHtml(item.meeting_place)}</td>
        </tr>
        <tr>
          <td colspan="2">
            <strong>Attendees :</strong>
            <ul class="notulen-attendees-list">
              ${attendeeLines.map((a) => `<li>${escapeHtml(a)}</li>`).join('')}
            </ul>
          </td>
          <td class="notulen-label" style="vertical-align: middle;">Note taker</td>
          <td style="vertical-align: middle;">${escapeHtml(item.note_taker)}</td>
        </tr>
        <tr class="notulen-section-row">
          <td colspan="4">Minutes of Meeting</td>
        </tr>
        <tr>
          <td class="notulen-label">Agenda</td>
          <td>${escapeHtml(item.agenda)}</td>
          <td class="notulen-label">Presenter</td>
          <td>${escapeHtml(item.presenter)}</td>
        </tr>
        <tr>
          <td colspan="4" class="notulen-discussion-cell">
            <strong>Discussion :</strong>
            ${formatDiscussionHtml(item.discussion)}
          </td>
        </tr>
      </table>

      ${showApprovalFooter ? `
        <div class="notulen-sign-footer">
          ${renderSignerBlock(org.ketua_title || 'KETUA', org.ketua_name || '', org.ketua_nip || '', { isPrimary: true, isApproved, item, org })}
        </div>
      ` : ''}
    </div>
  `;

  const page2Html = photos && photos.length > 0 ? `
    <div class="notulen-photos-page">
      ${photos.map((p) => `
        <div class="notulen-photo-item">
          <img src="/api/files/${p.file_id}" alt="${escapeHtml(p.file_name)}" />
        </div>
      `).join('')}
    </div>
  ` : '';

  return `${page1Html}${page2Html}`;
}

async function openNotulenPrintModal(id) {
  let { item, photos, org } = await api(`/api/notulen/${id}`);
  const activeOrg = org || state.org || {};
  const isApproved = ['Disetujui', 'Diarsipkan'].includes(item.status);
  const canAdjustSign = state.user.role === 'admin' || state.user.role === 'pimpinan';

  openModal(`Preview Notulen Rapat — ${item.notulen_no}`, `
    <div class="sign-control-bar">
      <div class="sign-control-group">
        <div>Status: ${badgeStatus(item.status)}</div>
        ${isApproved ? `
          <label>
            Mode TTD:
            <select id="not-preview-ttd" ${canAdjustSign ? '' : 'disabled'}>
              <option value="manual" ${item.ttd_mode === 'manual' ? 'selected' : ''}>TTD Basah</option>
              <option value="digital" ${item.ttd_mode === 'digital' ? 'selected' : ''}>TTD Digital</option>
            </select>
          </label>
        ` : `
          <span class="muted-text">Mode TTD (TTD Basah / TTD Digital) baru dapat dipilih setelah notulen <strong>Disetujui</strong>.</span>
        `}
      </div>
      <button type="button" id="btn-print-notulen" class="btn btn-primary btn-sm">Cetak / Simpan PDF (A4)</button>
    </div>
    <div id="preview-notulen-container">${buildNotulenHtml(item, photos, activeOrg)}</div>
  `, { wide: true });

  document.getElementById('btn-print-notulen').addEventListener('click', () => {
    document.getElementById('print-sheet-root').innerHTML = buildNotulenHtml(item, photos, activeOrg);
    window.print();
  });

  const ttdSel = document.getElementById('not-preview-ttd');
  if (ttdSel && canAdjustSign) {
    ttdSel.addEventListener('change', async () => {
      try {
        const res = await api(`/api/notulen/${item.id}/signature-options`, {
          method: 'POST',
          body: { ttd_mode: ttdSel.value, cap_mode: ttdSel.value },
        });
        item = res.item;
        document.getElementById('preview-notulen-container').innerHTML = buildNotulenHtml(item, photos, activeOrg);
        showToast('Mode TTD notulen diperbarui.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }
}

/* ==================== BUKU AGENDA & EKSPOR ==================== */
function renderAgenda(container) {
  const year = new Date().getFullYear();
  container.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="card-header"><h3 class="card-title">Buku Agenda Surat Masuk</h3></div>
        <p class="muted-text">Filter rentang tanggal penerimaan surat masuk untuk mengunduh rekap buku agenda dalam format CSV (Microsoft Excel).</p>
        <form id="agenda-in-form">
          <div class="form-grid-2">
            <div class="form-group"><label>Dari Tanggal</label><input name="fromDate" type="date" value="${year}-01-01" /></div>
            <div class="form-group"><label>Sampai Tanggal</label><input name="toDate" type="date" value="${year}-12-31" /></div>
          </div>
          <button type="submit" class="btn btn-primary">Unduh Agenda Surat Masuk (CSV)</button>
        </form>
      </div>

      <div class="card">
        <div class="card-header"><h3 class="card-title">Buku Agenda Surat Keluar</h3></div>
        <p class="muted-text">Filter rentang tanggal surat keluar untuk mengunduh daftar penomoran resmi dan status pengiriman.</p>
        <form id="agenda-out-form">
          <div class="form-grid-2">
            <div class="form-group"><label>Dari Tanggal</label><input name="fromDate" type="date" value="${year}-01-01" /></div>
            <div class="form-group"><label>Sampai Tanggal</label><input name="toDate" type="date" value="${year}-12-31" /></div>
          </div>
          <button type="submit" class="btn btn-primary">Unduh Agenda Surat Keluar (CSV)</button>
        </form>
      </div>
    </div>
  `;

  document.getElementById('agenda-in-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const qs = new URLSearchParams({ fromDate: fd.get('fromDate'), toDate: fd.get('toDate') });
    window.open(`/api/incoming/export?${qs.toString()}`, '_blank');
  });

  document.getElementById('agenda-out-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const qs = new URLSearchParams({ fromDate: fd.get('fromDate'), toDate: fd.get('toDate') });
    window.open(`/api/outgoing/export?${qs.toString()}`, '_blank');
  });
}

/* ==================== ARSIP BERKAS PENTING ==================== */
function formatFileSizeKb(bytes) {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

function canEditOrDeleteArchive(item) {
  const u = state.user;
  if (!u || !item) return false;
  if (u.role === 'super_admin') return true;
  if (item.uploaded_by && item.uploaded_by === u.id) return true;
  return (u.role === 'pimpinan' || u.role === 'admin') && (u.unit_code || 'DPC-UP3PKU') === item.unit_code;
}

async function renderArchives(container) {
  const f = state.filters.archives;
  const params = new URLSearchParams();
  if (f.q) params.set('q', f.q);
  if (f.category) params.set('category', f.category);
  if (f.scope) params.set('scope', f.scope);

  const res = await api(`/api/archives?${params.toString()}`);
  const items = res.items || [];

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">Brankas Arsip Berkas Penting (${items.length})</h3>
        <button id="btn-new-archive" class="btn btn-primary btn-sm">+ Simpan Berkas Penting</button>
      </div>

      <div class="toolbar">
        <input id="ars-search" class="search-input" type="search" placeholder="Cari judul, nomor SK/aturan, penerbit, atau keterangan..." value="${escapeHtml(f.q)}" />
        <select id="ars-category">
          <option value="">Semua Kategori</option>
          ${ARCHIVE_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}" ${f.category === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
        </select>
        <select id="ars-scope">
          <option value="">Semua Cakupan</option>
          <option value="semua_unit" ${f.scope === 'semua_unit' ? 'selected' : ''}>Seluruh DPD &amp; DPC</option>
          <option value="unit_sendiri" ${f.scope === 'unit_sendiri' ? 'selected' : ''}>Khusus Unit Saya</option>
        </select>
        <button id="ars-apply" class="btn btn-secondary btn-sm">Terapkan Filter</button>
      </div>

      ${items.length === 0 ? '<div class="empty-state">Belum ada berkas arsip penting sesuai filter. Klik <strong>+ Simpan Berkas Penting</strong> untuk mengunggah SK, Aturan PLN, atau Aturan Ketenagakerjaan.</div>' : `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Kode &amp; Tgl Dokumen</th>
                <th>Judul &amp; Nomor Dokumen</th>
                <th>Kategori &amp; Cakupan</th>
                <th>File Berkas</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              ${items.map((r) => {
                const canManage = canEditOrDeleteArchive(r);
                return `
                <tr>
                  <td>
                    <strong>${escapeHtml(r.archive_no)}</strong><br>
                    <span class="muted-text">${r.doc_date ? escapeHtml(formatDateId(r.doc_date)) : '-'}</span>
                  </td>
                  <td>
                    <strong>${escapeHtml(r.title)}</strong>
                    ${r.doc_number ? `<br><span class="muted-text">No: ${escapeHtml(r.doc_number)}${r.issuer ? ` • ${escapeHtml(r.issuer)}` : ''}</span>` : (r.issuer ? `<br><span class="muted-text">${escapeHtml(r.issuer)}</span>` : '')}
                    ${r.description ? `<br><span class="muted-text">${escapeHtml(r.description)}</span>` : ''}
                  </td>
                  <td>
                    <span class="badge badge-diproses">${escapeHtml(r.category)}</span><br>
                    ${r.scope === 'semua_unit'
                      ? '<span class="badge badge-digital-sync" style="margin-top:4px;">Seluruh DPD &amp; DPC</span>'
                      : `<span class="badge badge-biasa" style="margin-top:4px;">Unit ${escapeHtml(r.unit_label || r.unit_code)}</span>`}
                  </td>
                  <td>
                    <a href="/api/files/${r.file_id}" target="_blank" class="btn btn-secondary btn-sm">Unduh / Buka</a><br>
                    <span class="muted-text">${escapeHtml(r.file_name)} (${escapeHtml(formatFileSizeKb(r.file_size))})</span>
                  </td>
                  <td>
                    <div class="table-actions">
                      <button class="btn btn-primary btn-sm" data-ars-action="preview" data-id="${r.id}">Lihat Detail</button>
                      ${canManage ? `<button class="btn btn-secondary btn-sm" data-ars-action="edit" data-id="${r.id}">Edit</button>` : ''}
                      ${canManage ? `<button class="btn btn-danger btn-sm" data-ars-action="delete" data-id="${r.id}">Hapus</button>` : ''}
                    </div>
                  </td>
                </tr>
              `; }).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;

  document.getElementById('btn-new-archive').addEventListener('click', () => openArchiveFormModal(null, container));
  const applyFilter = () => {
    state.filters.archives.q = document.getElementById('ars-search').value.trim();
    state.filters.archives.category = document.getElementById('ars-category').value;
    state.filters.archives.scope = document.getElementById('ars-scope').value;
    renderArchives(container);
  };
  document.getElementById('ars-apply').addEventListener('click', applyFilter);
  document.getElementById('ars-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') applyFilter();
  });

  container.querySelectorAll('[data-ars-action]').forEach((btn) => {
    const id = Number(btn.dataset.id);
    const act = btn.dataset.arsAction;
    const item = items.find((x) => x.id === id);
    if (!item) return;
    btn.addEventListener('click', async () => {
      if (act === 'preview') {
        openArchivePreviewModal(item);
      } else if (act === 'edit') {
        openArchiveFormModal(item, container);
      } else if (act === 'delete') {
        if (!confirm(`Hapus arsip "${item.title}"?`)) return;
        try {
          await api(`/api/archives/${id}`, { method: 'DELETE' });
          showToast('Berkas arsip dihapus.', 'success');
          renderArchives(container);
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });
  });
}

function openArchivePreviewModal(item) {
  const mime = String(item.file_mime || '').toLowerCase();
  const isPdf = mime === 'application/pdf';
  const isImg = mime.startsWith('image/');
  openModal(`Arsip — ${item.archive_no}`, `
    <div class="detail-grid" style="margin-bottom:14px;">
      <div class="detail-item"><label>Judul Berkas</label><div><strong>${escapeHtml(item.title)}</strong></div></div>
      <div class="detail-item"><label>Kategori</label><div>${escapeHtml(item.category)}</div></div>
      <div class="detail-item"><label>Nomor SK / Aturan</label><div>${escapeHtml(item.doc_number || '-')}</div></div>
      <div class="detail-item"><label>Tanggal Dokumen</label><div>${item.doc_date ? escapeHtml(formatDateId(item.doc_date)) : '-'}</div></div>
      <div class="detail-item"><label>Penerbit / Instansi</label><div>${escapeHtml(item.issuer || '-')}</div></div>
      <div class="detail-item"><label>Cakupan &amp; Pengunggah</label><div>${item.scope === 'semua_unit' ? 'Seluruh DPD &amp; DPC' : `Khusus ${escapeHtml(item.unit_label || item.unit_code)}`} • ${escapeHtml(item.uploaded_by_name || '-')}</div></div>
    </div>
    ${item.description ? `<div class="form-group"><label>Keterangan / Ringkasan</label><div style="background:#f8fafc;padding:10px;border-radius:8px;border:1px solid #e2e8f0;white-space:pre-wrap;">${escapeHtml(item.description)}</div></div>` : ''}
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
      <span class="muted-text">File: <strong>${escapeHtml(item.file_name)}</strong> (${escapeHtml(formatFileSizeKb(item.file_size))})</span>
      <a href="/api/files/${item.file_id}" target="_blank" class="btn btn-primary btn-sm">Buka / Unduh File Asli</a>
    </div>
    ${isPdf ? `<iframe src="/api/files/${item.file_id}" style="width:100%;height:520px;border:1px solid #cbd5e1;border-radius:8px;"></iframe>` : ''}
    ${isImg ? `<div style="text-align:center;background:#f8fafc;padding:12px;border-radius:8px;border:1px solid #cbd5e1;"><img src="/api/files/${item.file_id}" alt="${escapeHtml(item.title)}" style="max-width:100%;max-height:520px;object-fit:contain;" /></div>` : ''}
    ${!isPdf && !isImg ? '<div class="alert alert-info">Pratinjau langsung mendukung PDF &amp; gambar. Untuk berkas Word/dokumen lainnya, silakan klik tombol <strong>Buka / Unduh File Asli</strong> di atas.</div>' : ''}
  `, { wide: true });
}

function openArchiveFormModal(item = null, container) {
  const isEdit = Boolean(item);
  const today = new Date().toISOString().slice(0, 10);

  openModal(isEdit ? `Edit Arsip (${item.archive_no})` : 'Simpan Berkas Penting ke Arsip', `
    <form id="archive-form">
      <div class="form-group">
        <label>Judul Berkas / Peraturan / SK *</label>
        <input name="title" required value="${escapeHtml(item?.title || '')}" placeholder="Mis. SK Kepengurusan DPD UID RKR / UU Cipta Kerja Ketenagakerjaan / Perdir Disiplin Pegawai PLN" />
      </div>

      <div class="form-grid-2">
        <div class="form-group">
          <label>Kategori Berkas *</label>
          <select name="category" required>
            ${ARCHIVE_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}" ${item?.category === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label>Cakupan Akses Berkas</label>
          <select name="scope">
            <option value="semua_unit" ${(item?.scope || 'semua_unit') === 'semua_unit' ? 'selected' : ''}>Seluruh Unit (DPD &amp; Semua DPC bisa akses)</option>
            <option value="unit_sendiri" ${item?.scope === 'unit_sendiri' ? 'selected' : ''}>Khusus Unit Saya (${escapeHtml(state.user?.unit_code || '')})</option>
          </select>
        </div>
      </div>

      <div class="form-grid-3">
        <div class="form-group">
          <label>Nomor SK / Peraturan</label>
          <input name="doc_number" value="${escapeHtml(item?.doc_number || '')}" placeholder="Mis. 012/KEP-DPP/SP-PLN/2026" />
        </div>
        <div class="form-group">
          <label>Tanggal Dokumen</label>
          <input name="doc_date" type="date" value="${escapeHtml(item?.doc_date || today)}" />
        </div>
        <div class="form-group">
          <label>Penerbit / Instansi</label>
          <input name="issuer" value="${escapeHtml(item?.issuer || '')}" placeholder="Mis. DPP SP PLN / Direksi PLN / Kemenaker" />
        </div>
      </div>

      <div class="form-group">
        <label>Keterangan / Catatan Penting</label>
        <textarea name="description" rows="2" placeholder="Ringkasan singkat isi atau pasal penting...">${escapeHtml(item?.description || '')}</textarea>
      </div>

      <div class="form-group">
        <label>${isEdit ? 'Ganti File Berkas (Opsional, PDF/Gambar/DOC/DOCX maks. 10 MB)' : 'Upload File Berkas * (PDF, Gambar, DOC/DOCX maks. 10 MB)'}</label>
        <input name="file" type="file" ${isEdit ? '' : 'required'} accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx" />
        ${item?.file_name ? `<small class="muted-text">File saat ini: ${escapeHtml(item.file_name)} (biarkan kosong jika tidak diganti)</small>` : ''}
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="modal-cancel">Batal</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'Simpan Perubahan' : 'Simpan ke Arsip'}</button>
      </div>
    </form>
  `);

  document.getElementById('modal-cancel').addEventListener('click', closeModal);
  document.getElementById('archive-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const formData = new FormData(e.target);
    if (!formData.get('file') || formData.get('file').size === 0) {
      formData.delete('file');
    }
    try {
      await api(isEdit ? `/api/archives/${item.id}` : '/api/archives', {
        method: isEdit ? 'PUT' : 'POST',
        body: formData,
        isMultipart: true,
      });
      closeModal();
      showToast(isEdit ? 'Berkas arsip diperbarui.' : 'Berkas penting berhasil disimpan ke arsip.', 'success');
      renderArchives(container);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

/* ==================== PENGATURAN ORGANISASI, KOP & TTD/CAP DIGITAL ==================== */
async function renderSettings(container) {
  const { org } = await api('/api/settings');
  state.org = org;
  const isAdmin = state.user.role === 'admin' || state.user.role === 'super_admin';
  const canManageSignAssets = state.user.role === 'admin' || state.user.role === 'pimpinan' || state.user.role === 'super_admin';

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">Identitas Organisasi & Kop Surat Resmi</h3>
        ${!isAdmin ? '<span class="badge badge-biasa">Hanya Baca (Khusus Admin)</span>' : ''}
      </div>
      <form id="settings-form">
        <div class="form-grid-3">
          <div class="form-group"><label>Tingkatan Organisasi (Baris 1 Kop)</label><input name="org_level" value="${escapeHtml(org.org_level)}" ${isAdmin ? '' : 'readonly'} required /></div>
          <div class="form-group"><label>Nama Organisasi (Baris 2 Kop)</label><input name="org_name" value="${escapeHtml(org.org_name)}" ${isAdmin ? '' : 'readonly'} required /></div>
          <div class="form-group"><label>Nama Unit / Cabang (Baris 3 Kop)</label><input name="unit_name" value="${escapeHtml(org.unit_name || '')}" ${isAdmin ? '' : 'readonly'} placeholder="Mis. UP3 PEKANBARU" /></div>
        </div>
        <div class="form-grid-2">
          <div class="form-group"><label>Kode Unit Penomoran</label><input name="unit_code" value="${escapeHtml(org.unit_code)}" ${isAdmin ? '' : 'readonly'} required /></div>
          <div class="form-group"><label>Format Nomor Surat</label><input name="letter_no_format" value="${escapeHtml(org.letter_no_format || '{SEQ}/{UNIT}/SP-PLN/{ROMAN}/{YEAR}')}" ${isAdmin ? '' : 'readonly'} /></div>
        </div>
        <div class="form-group"><label>Alamat Sekretariat (Kop Surat)</label><input name="address" value="${escapeHtml(org.address)}" ${isAdmin ? '' : 'readonly'} required /></div>
        <div class="form-grid-3">
          <div class="form-group"><label>Telepon (Opsional)</label><input name="phone" value="${escapeHtml(org.phone)}" ${isAdmin ? '' : 'readonly'} /></div>
          <div class="form-group"><label>Email Resmi (Opsional)</label><input name="email" value="${escapeHtml(org.email)}" ${isAdmin ? '' : 'readonly'} /></div>
          <div class="form-group"><label>Website & Kota Surat</label>
            <div style="display:flex;gap:6px;">
              <input name="website" value="${escapeHtml(org.website)}" ${isAdmin ? '' : 'readonly'} placeholder="Website" />
              <input name="city" value="${escapeHtml(org.city)}" ${isAdmin ? '' : 'readonly'} style="width:45%;" placeholder="Kota" />
            </div>
          </div>
        </div>

        <h4 style="margin:8px 0;color:var(--pln-navy);">Penandatangan Surat Default (Ketua)</h4>
        <div class="form-grid-3">
          <div class="form-group"><label>Jabatan</label><input name="ketua_title" value="${escapeHtml(org.ketua_title)}" ${isAdmin ? '' : 'readonly'} /></div>
          <div class="form-group"><label>Nama Lengkap</label><input name="ketua_name" value="${escapeHtml(org.ketua_name)}" ${isAdmin ? '' : 'readonly'} /></div>
          <div class="form-group"><label>NIP (Opsional)</label><input name="ketua_nip" value="${escapeHtml(org.ketua_nip)}" ${isAdmin ? '' : 'readonly'} /></div>
        </div>

        ${isAdmin ? '<button type="submit" class="btn btn-primary">Simpan Pengaturan Kop Surat</button>' : ''}
      </form>
    </div>

    ${canManageSignAssets ? `
      <div class="grid-2">
        <div class="card">
          <div class="card-header"><h3 class="card-title">Pratinjau TTD Digital (QR Code)</h3></div>
          <p class="muted-text">Ketika dokumen sudah <strong>Disetujui</strong> dan dipilih mode <strong>TTD Digital</strong>, sistem otomatis menyematkan <strong>QR Code Verifikasi</strong> resmi di antara jabatan dan nama penandatangan seperti standar surat PLN.</p>
          <div style="padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;display:flex;justify-content:center;">
            <div class="sig-box">
              <div class="sig-title">${escapeHtml(org.ketua_title || 'KETUA')}</div>
              <div class="sig-visual-area is-digital">
                <div class="sig-qr-wrap">${renderQrSvg(`${window.location.origin}/verify?token=SPPLN-VER-2026-0001`, 64)}</div>
              </div>
              <div class="sig-name">${escapeHtml(org.ketua_name || '')}</div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-header"><h3 class="card-title">Logo Kanan Kop Surat Organisasi</h3></div>
          <p class="muted-text">Anda dapat mengganti logo Serikat Pekerja di kanan atas Kop Surat dengan berkas gambar PNG/JPG khusus unit Anda.</p>
          <div style="margin-bottom:14px;padding:10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;display:flex;align-items:center;gap:14px;">
            <img src="${org.logo_right_file_id ? `/api/files/${org.logo_right_file_id}` : '/assets/logo-sp-pln.png'}" alt="Logo SP PLN" style="width:68px;height:68px;object-fit:contain;" />
            <div class="muted-text">
              ${org.logo_right_file_id ? 'Menggunakan logo kustom unit.' : 'Menggunakan logo resmi bawaan SP PLN.'}
            </div>
          </div>

          <form id="upload-logo-form">
            <div class="form-group">
              <label>Unggah Logo Kanan Kop Surat (PNG/JPG)</label>
              <input type="file" name="file" accept=".png,.jpg,.jpeg,.webp" required />
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
              <button type="submit" class="btn btn-secondary btn-sm">Unggah Logo Kanan</button>
              ${org.logo_right_file_id ? '<button type="button" class="btn btn-danger btn-sm" data-del-asset="logo_right">Pakai Logo Bawaan</button>' : ''}
            </div>
          </form>
        </div>
      </div>
    ` : ''}
  `;

  if (isAdmin) {
    document.getElementById('settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target).entries());
      try {
        const res = await api('/api/settings', { method: 'PUT', body });
        state.org = res.org;
        updateUserUI();
        showToast('Pengaturan organisasi & kop surat disimpan.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  if (canManageSignAssets) {
    initSignaturePad(container);

    const bindAssetUpload = (formId, assetType) => {
      document.getElementById(formId)?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        fd.append('asset_type', assetType);
        try {
          const res = await api('/api/settings/assets', { method: 'POST', body: fd, isMultipart: true });
          state.org = res.org;
          showToast('Berkas berhasil diunggah.', 'success');
          renderSettings(container);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    };

    bindAssetUpload('upload-sig-form', 'signature');
    bindAssetUpload('upload-stamp-form', 'stamp');
    bindAssetUpload('upload-logo-form', 'logo_right');

    container.querySelectorAll('[data-del-asset]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await api(`/api/settings/assets/${btn.dataset.delAsset}`, { method: 'DELETE' });
          state.org = res.org;
          showToast('Aset dihapus.', 'success');
          renderSettings(container);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }
}

function initSignaturePad(container) {
  const canvas = document.getElementById('sig-pad');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.strokeStyle = '#0f2b6d';
  ctx.lineWidth = 2.6;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  let drawing = false;
  let hasStroke = false;

  const getPos = (e) => {
    const rect = canvas.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const start = (e) => {
    e.preventDefault();
    drawing = true;
    hasStroke = true;
    const pos = getPos(e);
    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y);
  };

  const move = (e) => {
    if (!drawing) return;
    e.preventDefault();
    const pos = getPos(e);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
  };

  const end = () => {
    drawing = false;
  };

  canvas.addEventListener('mousedown', start);
  canvas.addEventListener('mousemove', move);
  window.addEventListener('mouseup', end);
  canvas.addEventListener('touchstart', start, { passive: false });
  canvas.addEventListener('touchmove', move, { passive: false });
  window.addEventListener('touchend', end);

  document.getElementById('sig-pad-clear').addEventListener('click', () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    hasStroke = false;
  });

  document.getElementById('sig-pad-save').addEventListener('click', async () => {
    if (!hasStroke) {
      return showToast('Silakan gambar tanda tangan di kanvas terlebih dahulu.', 'error');
    }
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const res = await api('/api/settings/assets', {
        method: 'POST',
        body: { asset_type: 'signature', data_url: dataUrl },
      });
      state.org = res.org;
      showToast('Tanda tangan digital berhasil disimpan.', 'success');
      renderSettings(container);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

/* ==================== MANAJEMEN PENGGUNA ==================== */
async function renderUsers(container) {
  const { items, units } = await api('/api/users');
  if (Array.isArray(units)) state.units = units;
  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">Daftar Akun Pengguna (${items.length})</h3>
        <button id="btn-add-user" class="btn btn-primary btn-sm">+ Tambah Pengguna</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Username</th><th>Unit Organisasi</th><th>Nama & NIP</th><th>Jabatan & Bidang</th><th>Peran</th><th>Status</th><th>Aksi</th></tr>
          </thead>
          <tbody>
            ${items.map((u) => `
              <tr>
                <td><strong>${escapeHtml(u.username)}</strong></td>
                <td><span class="badge badge-biasa">${escapeHtml(u.unit_code || 'DPC-UP3PKU')}</span></td>
                <td>${escapeHtml(u.full_name)}<br><span class="muted-text">${escapeHtml(u.nip || '-')}</span></td>
                <td>${escapeHtml(u.jabatan)}<br><span class="muted-text">${escapeHtml(u.bidang)}</span></td>
                <td><span class="badge badge-diproses">${escapeHtml(u.role)}</span></td>
                <td>${u.is_active ? '<span class="badge badge-terkirim">Aktif</span>' : '<span class="badge badge-segera">Nonaktif</span>'}</td>
                <td><button class="btn btn-secondary btn-sm" data-edit-user="${u.id}">Edit / Reset</button></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('btn-add-user').addEventListener('click', () => openUserFormModal(null, container));
  container.querySelectorAll('[data-edit-user]').forEach((btn) => {
    const u = items.find((x) => x.id === Number(btn.dataset.editUser));
    btn.addEventListener('click', () => openUserFormModal(u, container));
  });
}

function openUserFormModal(user, container) {
  const isEdit = Boolean(user);
  const unitOptions = state.units.length > 0 ? state.units : [
    { unit_code: 'DPD-RKR', short_label: 'DPD UID RKR' },
    { unit_code: 'DPC-UP3PKU', short_label: 'DPC UP3 PEKANBARU' },
  ];
  openModal(isEdit ? `Edit Akun: ${user.username}` : 'Tambah Pengguna Baru', `
    <form id="user-form">
      <div class="form-grid-3">
        <div class="form-group">
          <label>Username *</label>
          <input name="username" value="${escapeHtml(user?.username || '')}" ${isEdit ? 'readonly' : 'required'} placeholder="huruf kecil tanpa spasi" />
        </div>
        <div class="form-group">
          <label>${isEdit ? 'Password Baru (Kosongkan jika tetap)' : 'Password Awal *'}</label>
          <input name="new_password" type="password" ${isEdit ? '' : 'required'} minlength="6" placeholder="Minimal 6 karakter" />
        </div>
        <div class="form-group">
          <label>Unit Organisasi *</label>
          <select name="unit_code">
            ${unitOptions.map((un) => `<option value="${escapeHtml(un.unit_code)}" ${(user?.unit_code || 'DPC-UP3PKU') === un.unit_code ? 'selected' : ''}>${escapeHtml(un.short_label)} (${escapeHtml(un.unit_code)})</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="form-grid-2">
        <div class="form-group"><label>Nama Lengkap *</label><input name="full_name" required value="${escapeHtml(user?.full_name || '')}" /></div>
        <div class="form-group"><label>NIP PLN</label><input name="nip" value="${escapeHtml(user?.nip || '')}" placeholder="Mis. 8811034Z" /></div>
      </div>

      <div class="form-grid-3">
        <div class="form-group"><label>Jabatan Organisasi *</label><input name="jabatan" required value="${escapeHtml(user?.jabatan || '')}" /></div>
        <div class="form-group">
          <label>Bidang</label>
          <select name="bidang">
            ${BIDANG_LIST.map((b) => `<option value="${b}" ${user?.bidang === b ? 'selected' : ''}>${b}</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label>Hak Akses (Role)</label>
          <select name="role">
            <option value="pengurus" ${user?.role === 'pengurus' ? 'selected' : ''}>pengurus (Sekretariat/Bidang)</option>
            <option value="pimpinan" ${user?.role === 'pimpinan' ? 'selected' : ''}>pimpinan (Ketua Unit)</option>
            <option value="admin" ${user?.role === 'admin' ? 'selected' : ''}>admin</option>
            ${state.user.role === 'super_admin' ? `<option value="super_admin" ${user?.role === 'super_admin' ? 'selected' : ''}>super_admin</option>` : ''}
          </select>
        </div>
      </div>

      ${isEdit ? `
        <div class="form-group">
          <label>Status Akun</label>
          <select name="is_active">
            <option value="1" ${user.is_active ? 'selected' : ''}>Aktif</option>
            <option value="0" ${!user.is_active ? 'selected' : ''}>Nonaktif</option>
          </select>
        </div>
      ` : ''}

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" id="modal-cancel">Batal</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'Simpan Perubahan' : 'Buat Akun'}</button>
      </div>
    </form>
  `);

  document.getElementById('modal-cancel').addEventListener('click', closeModal);
  document.getElementById('user-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = Object.fromEntries(new FormData(e.target).entries());
    try {
      if (isEdit) {
        const body = {
          full_name: raw.full_name,
          nip: raw.nip,
          jabatan: raw.jabatan,
          bidang: raw.bidang,
          role: raw.role,
          unit_code: raw.unit_code,
          is_active: raw.is_active === '1',
        };
        if (raw.new_password) body.new_password = raw.new_password;
        await api(`/api/users/${user.id}`, { method: 'PUT', body });
        showToast('Akun pengguna diperbarui.', 'success');
      } else {
        await api('/api/users', {
          method: 'POST',
          body: {
            username: raw.username,
            password: raw.new_password,
            full_name: raw.full_name,
            nip: raw.nip,
            jabatan: raw.jabatan,
            bidang: raw.bidang,
            role: raw.role,
            unit_code: raw.unit_code,
          },
        });
        showToast('Akun pengguna baru berhasil dibuat.', 'success');
      }
      closeModal();
      await loadSharedLists();
      renderUsers(container);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

/* ==================== LOG AKTIVITAS ==================== */
async function renderAudit(container) {
  const { items } = await api('/api/audit-logs?limit=80');
  container.innerHTML = `
    <div class="card">
      <div class="card-header"><h3 class="card-title">Log Aktivitas Sistem Terbaru</h3></div>
      ${items.length === 0 ? '<div class="empty-state">Belum ada catatan aktivitas.</div>' : `
        <div class="table-wrap">
          <table>
            <thead><tr><th>Waktu</th><th>Pengguna</th><th>Aksi</th><th>Entitas</th><th>Keterangan</th></tr></thead>
            <tbody>
              ${items.map((a) => `
                <tr>
                  <td>${escapeHtml(new Date(a.created_at).toLocaleString('id-ID'))}</td>
                  <td><strong>${escapeHtml(a.username)}</strong></td>
                  <td><span class="badge badge-biasa">${escapeHtml(a.action)}</span></td>
                  <td>${escapeHtml(a.entity_type)} #${escapeHtml(a.entity_id ?? '-')}</td>
                  <td>${escapeHtml(a.detail)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;
}

/* ==================== AKUN & UBAH PASSWORD ==================== */
function renderAccount(container) {
  const u = state.user;
  container.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="card-header"><h3 class="card-title">Profil Pengguna Aktif</h3></div>
        <div class="detail-grid">
          <div class="detail-item"><label>Username</label><div>${escapeHtml(u.username)}</div></div>
          <div class="detail-item"><label>Hak Akses</label><div>${escapeHtml(u.role)}</div></div>
          <div class="detail-item"><label>Nama Lengkap</label><div>${escapeHtml(u.full_name)}</div></div>
          <div class="detail-item"><label>NIP</label><div>${escapeHtml(u.nip || '-')}</div></div>
          <div class="detail-item"><label>Jabatan</label><div>${escapeHtml(u.jabatan)}</div></div>
          <div class="detail-item"><label>Bidang</label><div>${escapeHtml(u.bidang)}</div></div>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h3 class="card-title">Ubah Kata Sandi</h3></div>
        <form id="change-pw-form">
          <div class="form-group">
            <label>Kata Sandi Saat Ini *</label>
            <input name="currentPassword" type="password" required autocomplete="current-password" />
          </div>
          <div class="form-group">
            <label>Kata Sandi Baru (minimal 6 karakter) *</label>
            <input name="newPassword" type="password" required minlength="6" autocomplete="new-password" />
          </div>
          <div class="form-group">
            <label>Konfirmasi Kata Sandi Baru *</label>
            <input name="confirmPassword" type="password" required minlength="6" autocomplete="new-password" />
          </div>
          <button type="submit" class="btn btn-primary">Perbarui Kata Sandi</button>
        </form>
      </div>
    </div>
  `;

  document.getElementById('change-pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const currentPassword = fd.get('currentPassword');
    const newPassword = fd.get('newPassword');
    const confirmPassword = fd.get('confirmPassword');

    if (newPassword !== confirmPassword) {
      return showToast('Konfirmasi kata sandi baru tidak cocok.', 'error');
    }

    try {
      await api('/api/auth/change-password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      e.target.reset();
      showToast('Kata sandi berhasil diperbarui.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

/* ==================== GLOBAL EVENT BINDINGS ==================== */
function initEvents() {
  // Login Form
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('login-error');
    const submitBtn = document.getElementById('login-submit');
    errBox.classList.add('hidden');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Memproses...';

    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-password').value;

    try {
      await apiRequest('/api/auth/login', {
        method: 'POST',
        body: { username, password },
      });
      const me = await api('/api/auth/me');
      state.user = me.user;
      state.org = me.org;
      state.units = me.units || [];
      await loadSharedLists();
      e.target.reset();
      showAppShell();
      startLiveSyncPolling();
      navigate('dashboard');
      showToast(`Selamat datang, ${state.user.full_name}`, 'success');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Masuk Aplikasi';
    }
  });

  // Password visibility toggle
  document.getElementById('toggle-password').addEventListener('click', () => {
    const inp = document.getElementById('login-password');
    const btn = document.getElementById('toggle-password');
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    btn.textContent = show ? 'Tutup' : 'Lihat';
  });

  // Demo quick-fill buttons
  document.querySelectorAll('.demo-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.getElementById('login-username').value = chip.dataset.user;
      document.getElementById('login-password').value = chip.dataset.pass;
    });
  });

  // Sidebar navigation
  document.querySelectorAll('#sidebar-nav .nav-item').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.route));
  });

  // Logout
  document.getElementById('btn-logout').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    stopLiveSyncPolling();
    state.user = null;
    showLoginScreen();
    showToast('Anda telah keluar dari sistem.');
  });

  // Mobile menu toggle
  document.getElementById('btn-mobile-menu').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
  });

  // Modal close
  document.getElementById('modal-close').addEventListener('click', closeModal);
  document.getElementById('modal-overlay').addEventListener('click', (e) => {
    if (e.target.id === 'modal-overlay') closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
  });
}

initEvents();
bootstrap();
