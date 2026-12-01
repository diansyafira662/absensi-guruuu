/* ============================================================
   ABSENSI GURU AN NAMIROH — app.js
   Multi-Device PWA: Central Database (Supabase/PostgreSQL),
   Realtime Sync, Camera (WebRTC), GPS (Geolocation API),
   Microsoft Excel Export & Graph API, Offline-capable Shell
   ============================================================ */

import './app.css';
import { createClient } from '@supabase/supabase-js';

'use strict';

// ============================================================
// 1. GLOBAL STATE & SESSION STORAGE
// ============================================================
const DEFAULT_LOGO = '/assets/logo-an-namiroh.png';
const SESSION_KEY = 'app_session_v2';

const DEFAULT_SETTINGS = {
  namaSekolah: 'SMP AN NAMIROH',
  lokasiLat: 0.5100,
  lokasiLng: 101.4479,
  radiusMeters: 200,
  jamMasukMulai: '06:30',
  jamMasukSelesai: '08:00',
  toleransiMenitTerlambat: 15,
  jamPulang: '15:30',
  hariAktif: ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat'],
  wajibFoto: true,
  wajibGPS: true,
  customLogo: null,
};

const APP = {
  currentUser: null,
  currentRole: null, // 'guru' | 'admin'
  authToken: null,
  currentSection: null,
  gpsWatcher: null,
  cameraStream: null,
  capturedPhoto: null,
  lastLocation: null,
  absensiMode: null, // 'masuk' | 'pulang'
  deferredInstallPrompt: null,

  // Data pusat (disinkronkan dari server — bukan dari localStorage)
  settings: { ...DEFAULT_SETTINGS },
  data: {
    guruList: [],
    absensiRecords: [],
    izinRequests: [],
    jadwalPiket: [],
    logAktivitas: [],
  },

  // Status koneksi & sinkronisasi
  health: null,
  excelGraph: { configured: false, targetLabel: 'Belum dikonfigurasi' },
  syncState: 'idle', // 'idle' | 'syncing' | 'synced' | 'error'
  lastSyncAt: null,
  lastSyncError: null,
  syncPromise: null,
  lastSyncTriggerMs: 0,
  pollTimer: null,
  clockTimer: null,
  realtimeClient: null,
  realtimeChannel: null,
  migrasiFilePayload: null,
};

const store = {
  get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
  remove: (k) => localStorage.removeItem(k),
};

// ============================================================
// 2. API CLIENT & DATABASE HEALTH / SYNC
// ============================================================
async function apiFetch(path, options = {}) {
  const headers = {
    'Accept': 'application/json',
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(APP.authToken ? { 'Authorization': `Bearer ${APP.authToken}` } : {}),
    ...(options.headers || {}),
  };

  let resp;
  try {
    resp = await fetch(path, {
      ...options,
      headers,
      cache: 'no-store',
    });
  } catch {
    const netErr = new Error('Tidak dapat menghubungi server. Periksa koneksi internet Anda.');
    netErr.code = 'NETWORK_ERROR';
    throw netErr;
  }

  let data = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }

  if (resp.status === 401 && APP.authToken && !path.startsWith('/api/auth')) {
    clearSessionState();
    showPage('page-login');
    showAlert('login-alert', data?.error || 'Sesi login berakhir. Silakan masuk kembali.', 'warning');
    const err = new Error(data?.error || 'Sesi login berakhir.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  if (!resp.ok || !data || data.ok === false) {
    const err = new Error(data?.error || `Permintaan gagal (HTTP ${resp.status}).`);
    err.code = data?.code || 'API_ERROR';
    err.status = resp.status;
    err.payload = data;
    throw err;
  }

  return data;
}

function saveSessionState(token, user, role) {
  APP.authToken = token;
  APP.currentUser = user;
  APP.currentRole = role;
  store.set(SESSION_KEY, { token, user, role });
}

function clearSessionState() {
  stopRealtimeAndPolling();
  APP.authToken = null;
  APP.currentUser = null;
  APP.currentRole = null;
  APP.data = { guruList: [], absensiRecords: [], izinRequests: [], jadwalPiket: [], logAktivitas: [] };
  APP.settings = { ...DEFAULT_SETTINGS };
  APP.syncState = 'idle';
  APP.lastSyncAt = null;
  APP.lastSyncError = null;
  store.remove(SESSION_KEY);
}

async function checkServerHealth() {
  try {
    const resp = await fetch('/api/health', { cache: 'no-store' });
    const health = await resp.json();
    APP.health = health;
    APP.excelGraph = health.excelGraph || APP.excelGraph;
    updateLoginDbBanner(health);
    updateSyncUI();
    return health;
  } catch {
    const fallback = {
      ok: false,
      database: { configured: false, connected: false, error: 'Gagal menghubungi server API (/api/health).' },
      excelGraph: { configured: false, targetLabel: 'Tidak diketahui' },
      realtime: { enabled: false },
    };
    APP.health = fallback;
    updateLoginDbBanner(fallback);
    updateSyncUI();
    return fallback;
  }
}

function updateLoginDbBanner(health) {
  const banner = el('login-db-banner');
  if (!banner) return;

  if (health?.database?.connected) {
    banner.className = 'alert alert-success';
    banner.innerHTML = '<span>🟢</span><span><strong>Database Pusat Terhubung</strong> — Seluruh perangkat tersinkron secara terpusat.</span>';
  } else if (health?.database && !health.database.configured) {
    banner.className = 'alert alert-warning';
    banner.innerHTML = `<span>⚠️</span><span><strong>Database Pusat Belum Dikonfigurasi.</strong><br>${escapeHtml(health.database.error || 'Tambahkan Environment Variables koneksi Supabase di dashboard Vercel.')}</span>`;
  } else {
    banner.className = 'alert alert-danger';
    banner.innerHTML = `<span>❌</span><span><strong>Database Pusat Tidak Terhubung:</strong> ${escapeHtml(health?.database?.error || 'Periksa konfigurasi server.')}</span>`;
  }

  // Tampilkan tombol backup data lokal jika ditemukan data lama di browser ini
  const legacy = getLocalLegacyData();
  const hasLegacy = legacy.guruList.length > 0 || legacy.absensiRecords.length > 0 || legacy.izinRequests.length > 0;
  const backupBox = el('login-local-backup-box');
  if (backupBox) {
    backupBox.style.display = hasLegacy ? 'block' : 'none';
  }
}

async function syncFromServer(manual = false) {
  if (!APP.authToken) return null;
  if (APP.syncPromise) return APP.syncPromise;

  APP.syncState = 'syncing';
  APP.lastSyncError = null;
  updateSyncUI();

  APP.syncPromise = (async () => {
    try {
      const res = await apiFetch('/api/sync', { method: 'GET' });
      const d = res.data || {};

      if (res.role === 'admin') {
        APP.data.guruList = d.guruList || [];
        APP.data.absensiRecords = d.absensiRecords || [];
        APP.data.izinRequests = d.izinRequests || [];
        APP.data.jadwalPiket = d.jadwalPiket || [];
        APP.data.logAktivitas = d.logAktivitas || [];
        if (res.excelGraph) APP.excelGraph = res.excelGraph;
      } else {
        if (d.currentUser) {
          APP.currentUser = d.currentUser;
          saveSessionState(APP.authToken, APP.currentUser, 'guru');
        }
        APP.data.absensiRecords = d.absensiRecords || [];
        APP.data.izinRequests = d.izinRequests || [];
        APP.data.jadwalPiket = d.jadwalPiket || [];
      }

      if (d.settings) {
        APP.settings = { ...DEFAULT_SETTINGS, ...d.settings };
      }

      if (!APP.health) APP.health = {};
      APP.health.ok = true;
      APP.health.database = { ...(APP.health.database || {}), configured: true, connected: true, error: null };

      APP.syncState = 'synced';
      APP.lastSyncAt = res.syncedAt || new Date().toISOString();
      APP.lastSyncError = null;
      APP.lastSyncTriggerMs = Date.now();

      applyLogo();
      updateSyncUI();
      refreshActiveView();

      if (manual) showToast('Data berhasil disinkronkan dari database pusat.', 'success');
      return res;
    } catch (err) {
      APP.syncState = 'error';
      APP.lastSyncError = err.message || 'Gagal sinkronisasi.';
      if (err.code === 'DB_NOT_CONFIGURED' || err.status === 503) {
        if (!APP.health) APP.health = {};
        APP.health.database = { ...(APP.health.database || {}), connected: false, error: err.message };
      }
      updateSyncUI();
      if (manual) showToast(`Sinkronisasi gagal: ${err.message}`, 'error', 4500);
      return null;
    } finally {
      APP.syncPromise = null;
    }
  })();

  return APP.syncPromise;
}

function refreshActiveView() {
  if (APP.currentRole === 'admin') {
    if (APP.currentUser) {
      el('admin-sidebar-name').textContent = APP.currentUser.nama || 'Administrator';
    }
    const sec = APP.currentSection || 'dashboard-admin';
    if (sec === 'dashboard-admin') renderDashboardAdmin();
    if (sec === 'admin-guru') renderAdminGuru();
    if (sec === 'admin-absensi') renderAdminAbsensi();
    if (sec === 'admin-izin') renderAdminIzin();
    if (sec === 'admin-laporan') renderAdminLaporan();
    if (sec === 'admin-jadwal') renderAdminJadwal();
    if (sec === 'admin-log') renderAdminLog();
    if (sec === 'admin-pengaturan') renderAdminPengaturan();
  } else if (APP.currentRole === 'guru') {
    renderGuruSidebar();
    renderGuruHeader();
    const sec = APP.currentSection || 'dashboard-guru';
    if (sec === 'dashboard-guru') renderDashboardGuru();
    if (sec === 'absensi-guru') renderAbsensiGuru();
    if (sec === 'izin-guru') renderIzinGuru();
    if (sec === 'riwayat-guru') renderRiwayatGuru();
    if (sec === 'profil-guru') renderProfilGuru();
  }
}

function updateSyncUI() {
  const dbBadge = el('sync-db-badge');
  const stateBadge = el('sync-state-badge');
  const lastTimeEl = el('sync-last-time');
  const excelBadge = el('sync-excel-badge');
  const errAlert = el('sync-error-alert');
  const guruSyncEl = el('guru-sync-status-text');

  const dbConnected = Boolean(APP.health?.database?.connected);
  const dbConfigured = Boolean(APP.health?.database?.configured);

  if (dbBadge) {
    if (dbConnected) {
      dbBadge.innerHTML = '<span class="badge badge-success">Terhubung (Pusat)</span>';
    } else if (!dbConfigured && APP.health) {
      dbBadge.innerHTML = '<span class="badge badge-warning">Belum Dikonfigurasi</span>';
    } else {
      dbBadge.innerHTML = '<span class="badge badge-danger">Terputus</span>';
    }
  }

  if (stateBadge) {
    if (APP.syncState === 'syncing') {
      stateBadge.innerHTML = '<span class="badge badge-warning">Menyinkronkan...</span>';
    } else if (APP.syncState === 'synced') {
      const modeLabel = APP.realtimeChannel ? 'Tersinkron (Realtime)' : 'Tersinkron (Auto)';
      stateBadge.innerHTML = `<span class="badge badge-success">${modeLabel}</span>`;
    } else if (APP.syncState === 'error') {
      stateBadge.innerHTML = '<span class="badge badge-danger">Gagal Sinkron</span>';
    } else {
      stateBadge.innerHTML = '<span class="badge badge-secondary">Menunggu</span>';
    }
  }

  const formattedSyncTime = APP.lastSyncAt
    ? new Date(APP.lastSyncAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'medium' })
    : 'Belum pernah';

  if (lastTimeEl) {
    lastTimeEl.textContent = formattedSyncTime;
  }

  if (excelBadge) {
    if (APP.excelGraph?.configured) {
      excelBadge.innerHTML = `<span class="badge badge-success">Siap (${escapeHtml(APP.excelGraph.targetLabel || 'OneDrive')})</span>`;
    } else {
      excelBadge.innerHTML = '<span class="badge badge-secondary">Ekspor CSV Lokal (Graph belum diatur)</span>';
    }
  }

  if (errAlert) {
    if (APP.lastSyncError || (APP.health && !dbConnected)) {
      errAlert.textContent = APP.lastSyncError || APP.health?.database?.error || 'Koneksi database terputus.';
      errAlert.style.display = 'flex';
    } else {
      errAlert.style.display = 'none';
    }
  }

  if (guruSyncEl) {
    if (APP.syncState === 'syncing') {
      guruSyncEl.textContent = '🔄 Menyinkronkan data terbaru...';
    } else if (APP.syncState === 'error') {
      guruSyncEl.textContent = `❌ Gagal sinkron: ${APP.lastSyncError || 'Periksa koneksi'}`;
    } else if (APP.lastSyncAt) {
      guruSyncEl.textContent = `🟢 Terakhir sinkron: ${formattedSyncTime}`;
    } else {
      guruSyncEl.textContent = '🔄 Menunggu sinkronisasi...';
    }
  }
}

function initRealtimeAndPolling() {
  stopRealtimeAndPolling();

  // 1. Polling berkala setiap 15 detik selama tab aktif
  APP.pollTimer = setInterval(() => {
    if (APP.authToken && document.visibilityState === 'visible') {
      syncFromServer(false);
    }
  }, 15000);

  // 2. Supabase Realtime listener pada tabel sync_signals (jika anonKey tersedia)
  const rt = APP.health?.realtime;
  if (rt?.enabled && rt.supabaseUrl && rt.anonKey) {
    try {
      APP.realtimeClient = createClient(rt.supabaseUrl, rt.anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      let debounceTimer = null;
      APP.realtimeChannel = APP.realtimeClient
        .channel('absensi-sync-signals')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'sync_signals' },
          () => {
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
              if (APP.authToken) syncFromServer(false);
            }, 350);
          }
        )
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') updateSyncUI();
        });
    } catch (err) {
      console.warn('[Realtime] Fallback ke polling berkala:', err?.message || err);
    }
  }
}

function stopRealtimeAndPolling() {
  if (APP.pollTimer) {
    clearInterval(APP.pollTimer);
    APP.pollTimer = null;
  }
  if (APP.realtimeClient && APP.realtimeChannel) {
    try {
      APP.realtimeClient.removeChannel(APP.realtimeChannel);
    } catch { /* ignore */ }
  }
  APP.realtimeChannel = null;
  APP.realtimeClient = null;
}

// ============================================================
// 3. UTILITY
// ============================================================
function formatDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatTime(d = new Date()) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatDateIndo(str) {
  if (!str) return '-';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des'];
  const days = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const d = new Date(str + 'T00:00:00');
  if (isNaN(d.getTime())) return str;
  return `${days[d.getDay()]}, ${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
}

function getDayName(d = new Date()) {
  return ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'][d.getDay()];
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function showToast(msg, type = 'info', duration = 3200) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = msg;
  container.appendChild(t);
  setTimeout(() => t.remove(), duration + 400);
}

function showAlert(id, msg, type = 'info') {
  const node = document.getElementById(id);
  if (!node) return;
  node.className = `alert alert-${type}`;
  node.innerHTML = `<span>${getAlertIcon(type)}</span><span>${escapeHtml(msg)}</span>`;
  node.style.display = 'flex';
}

function hideAlert(id) {
  const node = document.getElementById(id);
  if (node) node.style.display = 'none';
}

function getAlertIcon(type) {
  return { success: '✅', danger: '❌', warning: '⚠️', info: 'ℹ️' }[type] || 'ℹ️';
}

function el(id) { return document.getElementById(id); }

function setLoading(btnId, loading) {
  const btn = el(btnId);
  if (!btn) return;
  if (loading) btn.classList.add('btn-loading');
  else btn.classList.remove('btn-loading');
  btn.disabled = loading;
}

function getCurrentAbsensiToday(guruId) {
  const records = APP.data.absensiRecords || [];
  const today = formatDate();
  return records.find((r) => r.guruId === guruId && r.tanggal === today) || null;
}

// ============================================================
// 4. PAGE ROUTER
// ============================================================
function showPage(pageId) {
  document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'));
  const p = el(pageId);
  if (p) p.classList.add('active');
  window.scrollTo(0, 0);
}

// ============================================================
// 5. LOGIN
// ============================================================
function initLogin() {
  el('login-form').addEventListener('submit', handleLogin);
}

async function handleLogin(e) {
  e.preventDefault();
  hideAlert('login-alert');
  const username = el('login-username').value.trim();
  const password = el('login-password').value;
  const role = el('login-role').value;

  if (!username || !password) {
    showAlert('login-alert', 'Harap isi username dan password.', 'warning');
    return;
  }

  setLoading('btn-login', true);
  try {
    const res = await apiFetch('/api/auth', {
      method: 'POST',
      body: JSON.stringify({ action: 'login', role, username, password }),
    });

    saveSessionState(res.token, res.user, res.role);
    await checkServerHealth();
    const synced = await syncFromServer(false);
    if (!synced) {
      throw new Error(APP.lastSyncError || 'Berhasil login, tetapi gagal memuat data dari database pusat.');
    }

    initRealtimeAndPolling();

    if (res.role === 'admin') {
      initAdmin();
      showPage('page-admin');
    } else {
      initGuru();
      showPage('page-guru');
    }
    el('login-password').value = '';
  } catch (err) {
    clearSessionState();
    showAlert('login-alert', err.message || 'Gagal masuk. Periksa kredensial dan koneksi database.', 'danger');
  } finally {
    setLoading('btn-login', false);
  }
}

function handleLogout() {
  stopCamera();
  if (APP.gpsWatcher) {
    navigator.geolocation.clearWatch(APP.gpsWatcher);
    APP.gpsWatcher = null;
  }
  clearSessionState();
  applyLogo();
  showPage('page-login');
  checkServerHealth();
  showToast('Anda telah keluar.', 'info');
}

// ============================================================
// 6. GURU PAGES
// ============================================================
function initGuru() {
  renderGuruSidebar();
  renderGuruHeader();
  navigateGuru('dashboard-guru');
  updateClock();
  if (!APP.clockTimer) {
    APP.clockTimer = setInterval(updateClock, 1000);
  }
}

function renderGuruHeader() {
  el('guru-mobile-title').textContent = APP.currentUser?.nama?.split(',')[0] || 'Guru';
}

function renderGuruSidebar() {
  el('guru-sidebar-name').textContent = APP.currentUser?.nama || '';
  el('guru-sidebar-role').textContent = `${APP.currentUser?.mapel || ''} · Guru`;
}

function updateClock() {
  const now = new Date();
  const timeEl = el('current-time');
  const dateEl = el('current-date');
  if (timeEl) timeEl.textContent = formatTime(now);
  if (dateEl) {
    dateEl.textContent = `${getDayName(now)}, ${now.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des'][now.getMonth()]} ${now.getFullYear()}`;
  }
}

function navigateGuru(section) {
  document.querySelectorAll('#page-guru .nav-item').forEach((n) => n.classList.remove('active'));
  document.querySelectorAll('#page-guru .bottom-nav-item').forEach((n) => n.classList.remove('active'));
  document.querySelectorAll('#page-guru .section-view').forEach((s) => s.classList.remove('active'));

  const sectionEl = el(section);
  if (sectionEl) sectionEl.classList.add('active');

  document.querySelectorAll(`[data-guru-nav="${section}"]`).forEach((n) => n.classList.add('active'));

  closeSidebar('guru-sidebar');
  APP.currentSection = section;

  if (section === 'dashboard-guru') renderDashboardGuru();
  if (section === 'absensi-guru') renderAbsensiGuru();
  if (section === 'izin-guru') renderIzinGuru();
  if (section === 'riwayat-guru') renderRiwayatGuru();
  if (section === 'profil-guru') renderProfilGuru();

  // Sinkronkan data terbaru setiap berpindah halaman (dithrottle 3 detik)
  if (Date.now() - APP.lastSyncTriggerMs > 3000) {
    syncFromServer(false);
  }
}

function renderDashboardGuru() {
  const records = APP.data.absensiRecords || [];
  const guruId = APP.currentUser?.id;
  const thisMonth = new Date();
  const monthStr = `${thisMonth.getFullYear()}-${String(thisMonth.getMonth() + 1).padStart(2, '0')}`;

  const myRecords = records.filter((r) => r.guruId === guruId && r.tanggal.startsWith(monthStr));
  const hadir = myRecords.filter((r) => r.status === 'hadir' || r.status === 'terlambat').length;
  const izin = myRecords.filter((r) => r.status === 'izin').length;
  const alpha = myRecords.filter((r) => r.status === 'alpha').length;
  const terlambat = myRecords.filter((r) => r.status === 'terlambat').length;

  el('guru-stat-hadir').textContent = hadir;
  el('guru-stat-izin').textContent = izin;
  el('guru-stat-alpha').textContent = alpha;
  el('guru-stat-terlambat').textContent = terlambat;

  const today = getCurrentAbsensiToday(guruId);
  const todayBox = el('guru-today-box');
  if (today) {
    todayBox.innerHTML = `
      <div class="alert alert-${today.status === 'hadir' || today.status === 'terlambat' ? 'success' : 'info'}">
        <span>${today.status === 'hadir' ? '✅' : today.status === 'terlambat' ? '⏰' : '📋'}</span>
        <span>
          <strong>Status Hari Ini: ${ucfirst(today.status)}</strong><br>
          Masuk: ${today.jamMasuk || '-'} &nbsp;|&nbsp; Pulang: ${today.jamPulang || 'Belum absen'}
        </span>
      </div>`;
  } else {
    todayBox.innerHTML = `<div class="alert alert-warning"><span>⏰</span><span><strong>Belum absen hari ini!</strong><br>Silakan lakukan absensi masuk.</span></div>`;
  }

  const recent = [...records].filter((r) => r.guruId === guruId).sort((a, b) => b.tanggal.localeCompare(a.tanggal)).slice(0, 5);
  const recentEl = el('guru-recent-list');
  recentEl.innerHTML = recent.map((r) => `
    <div class="riwayat-card ${r.status}">
      <div class="riwayat-card-header">
        <span class="riwayat-date">${formatDateIndo(r.tanggal)}</span>
        <span class="badge badge-${statusBadge(r.status)}">${ucfirst(r.status)}</span>
      </div>
      <div class="riwayat-detail">Masuk: ${r.jamMasuk || '-'} &nbsp;·&nbsp; Pulang: ${r.jamPulang || '-'}</div>
    </div>`).join('') || '<p class="text-muted text-center p-2">Belum ada data absensi.</p>';

  updateSyncUI();
}

function ucfirst(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
function statusBadge(s) {
  return { hadir: 'success', izin: 'warning', alpha: 'danger', terlambat: 'info' }[s] || 'secondary';
}

// ============================================================
// 7. ABSENSI GURU (Kamera + GPS)
// ============================================================
function renderAbsensiGuru() {
  const today = getCurrentAbsensiToday(APP.currentUser?.id);
  const btnMasuk = el('btn-absensi-masuk');
  const btnPulang = el('btn-absensi-pulang');

  btnMasuk.classList.remove('done', 'disabled');
  btnPulang.classList.remove('done', 'disabled');

  if (today) {
    if (today.jamMasuk) {
      btnMasuk.classList.add('done');
      el('absensi-masuk-status').textContent = `✅ ${today.jamMasuk}`;
    } else {
      el('absensi-masuk-status').textContent = 'Belum absen';
    }
    if (today.jamPulang) {
      btnPulang.classList.add('done');
      el('absensi-pulang-status').textContent = `✅ ${today.jamPulang}`;
    } else {
      el('absensi-pulang-status').textContent = 'Belum absen';
    }
    if (!today.jamMasuk) {
      btnPulang.classList.add('disabled');
    }
  } else {
    btnPulang.classList.add('disabled');
    el('absensi-masuk-status').textContent = 'Belum absen';
    el('absensi-pulang-status').textContent = 'Belum absen';
  }

  const jadwal = getJadwalHariIni(APP.currentUser?.jadwal_piket);
  el('info-jam-masuk').textContent = `${jadwal.masuk} – ${jadwal.batasMasuk} (${jadwal.label})`;
  el('info-jam-pulang').textContent = `${jadwal.pulang} (${jadwal.label})`;
  el('info-radius').textContent = `${APP.settings.radiusMeters} meter`;
}

function openAbsensiModal(mode) {
  APP.absensiMode = mode;
  APP.capturedPhoto = null;
  APP.lastLocation = null;

  el('modal-absensi-title').textContent = mode === 'masuk' ? '📥 Absensi Masuk' : '📤 Absensi Pulang';
  el('btn-submit-absensi').textContent = mode === 'masuk' ? 'Absen Masuk' : 'Absen Pulang';

  el('camera-preview').style.display = 'none';
  el('camera-video').style.display = 'block';
  el('camera-overlay').classList.remove('hidden');
  el('camera-overlay').innerHTML = '<div class="spinner" style="border-top-color:#fff;width:28px;height:28px;"></div><p>Memulai kamera...</p>';
  resetGPSStatus();
  hideAlert('absensi-modal-alert');
  el('btn-capture').style.display = 'none';
  el('btn-retake').style.display = 'none';

  el('modal-absensi').classList.add('show');
  startCamera();
  startGPS();
}

function closeAbsensiModal() {
  stopCamera();
  if (APP.gpsWatcher) {
    navigator.geolocation.clearWatch(APP.gpsWatcher);
    APP.gpsWatcher = null;
  }
  el('modal-absensi').classList.remove('show');
}

async function startCamera() {
  stopCamera();
  const overlay = el('camera-overlay');
  const video = el('camera-video');

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    overlay.innerHTML = '<span style="font-size:2rem">📷</span><p>Kamera tidak didukung browser ini.<br>Gunakan Chrome atau Safari terbaru.</p>';
    return;
  }

  const constraints = {
    video: {
      facingMode: { ideal: 'user' },
      width: { ideal: 640 },
      height: { ideal: 480 },
    },
    audio: false,
  };

  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    APP.cameraStream = stream;
    video.srcObject = stream;
    video.setAttribute('playsinline', '');
    video.setAttribute('autoplay', '');
    video.setAttribute('muted', '');
    await video.play();
    overlay.classList.add('hidden');
    el('btn-capture').style.display = 'flex';
    updateCameraStatus('ok', '✅ Kamera aktif — posisikan wajah di dalam lingkaran');
  } catch (err) {
    let msg = 'Gagal mengakses kamera.';
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      msg = 'Izin kamera ditolak. Buka Pengaturan Browser → izinkan akses kamera untuk situs ini.';
    } else if (err.name === 'NotFoundError') {
      msg = 'Tidak ada kamera yang ditemukan pada perangkat ini.';
    } else if (err.name === 'NotReadableError') {
      msg = 'Kamera sedang digunakan aplikasi lain. Tutup aplikasi lain dan coba lagi.';
    } else if (err.name === 'OverconstrainedError') {
      retryCamera();
      return;
    }
    overlay.classList.remove('hidden');
    overlay.innerHTML = `<span style="font-size:2rem">📷</span><p style="color:#ff6b6b">${msg}</p>`;
    updateCameraStatus('err', '❌ ' + msg);
  }
}

async function retryCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    APP.cameraStream = stream;
    const video = el('camera-video');
    video.srcObject = stream;
    video.setAttribute('playsinline', '');
    await video.play();
    el('camera-overlay').classList.add('hidden');
    el('btn-capture').style.display = 'flex';
    updateCameraStatus('ok', '✅ Kamera aktif');
  } catch {
    el('camera-overlay').innerHTML = '<span style="font-size:2rem">📷</span><p style="color:#ff6b6b">Kamera tidak dapat diakses.</p>';
  }
}

function stopCamera() {
  if (APP.cameraStream) {
    APP.cameraStream.getTracks().forEach((t) => t.stop());
    APP.cameraStream = null;
  }
  const video = el('camera-video');
  if (video) video.srcObject = null;
}

function updateCameraStatus(type, msg) {
  const s = el('camera-status-text');
  if (s) {
    s.className = `camera-status ${type}`;
    s.textContent = msg;
  }
}

function capturePhoto() {
  const video = el('camera-video');
  const canvas = el('camera-canvas');
  const preview = el('camera-preview');
  if (!video || !canvas) return;

  canvas.width = video.videoWidth || 640;
  canvas.height = video.videoHeight || 480;
  const ctx = canvas.getContext('2d');
  ctx.translate(canvas.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0);

  APP.capturedPhoto = canvas.toDataURL('image/jpeg', 0.65);
  preview.src = APP.capturedPhoto;
  preview.style.display = 'block';
  video.style.display = 'none';
  el('camera-overlay').classList.add('hidden');
  stopCamera();

  el('btn-capture').style.display = 'none';
  el('btn-retake').style.display = 'flex';
  updateCameraStatus('ok', '✅ Foto berhasil diambil');
}

function retakePhoto() {
  APP.capturedPhoto = null;
  const preview = el('camera-preview');
  const video = el('camera-video');
  preview.style.display = 'none';
  video.style.display = 'block';
  el('camera-overlay').classList.remove('hidden');
  el('camera-overlay').innerHTML = '<div class="spinner" style="border-top-color:#fff;width:28px;height:28px;"></div><p>Memulai kamera...</p>';
  el('btn-capture').style.display = 'none';
  el('btn-retake').style.display = 'none';
  startCamera();
}

function resetGPSStatus() {
  const box = el('gps-status-box');
  if (box) {
    box.className = 'gps-status-box loading';
    box.innerHTML = `<span class="gps-icon">📡</span>
      <div><div class="gps-label">Mendapatkan lokasi...</div>
      <div class="gps-detail">Pastikan GPS aktif di perangkat Anda.</div></div>`;
  }
  const bar = el('distance-fill');
  if (bar) { bar.style.width = '0%'; bar.style.background = '#ccc'; }
}

function startGPS() {
  if (!navigator.geolocation) {
    updateGPSStatus('error', 'GPS tidak didukung browser ini.', null);
    return;
  }

  APP.gpsWatcher = navigator.geolocation.watchPosition(
    (pos) => {
      APP.lastLocation = pos;
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      const acc = pos.coords.accuracy;
      const dist = haversineDistance(lat, lng, APP.settings.lokasiLat, APP.settings.lokasiLng);
      const inRadius = dist <= APP.settings.radiusMeters;
      const pct = Math.min(100, (dist / APP.settings.radiusMeters) * 100);

      const bar = el('distance-fill');
      if (bar) {
        bar.style.width = `${pct}%`;
        bar.style.background = inRadius ? '#2E9915' : dist < APP.settings.radiusMeters * 1.5 ? '#f39c12' : '#e74c3c';
      }

      if (inRadius) {
        updateGPSStatus('ok',
          `✅ Dalam radius sekolah (${Math.round(dist)} m)`,
          `Akurasi: ±${Math.round(acc)} m · Koordinat: ${lat.toFixed(5)}, ${lng.toFixed(5)}`
        );
      } else {
        updateGPSStatus('error',
          `❌ Di luar radius (${Math.round(dist)} m dari sekolah)`,
          `Radius yang diizinkan: ${APP.settings.radiusMeters} m · Akurasi: ±${Math.round(acc)} m`
        );
      }
    },
    (err) => {
      let msg = 'Gagal mendapatkan lokasi.';
      if (err.code === 1) msg = 'Izin lokasi ditolak. Aktifkan GPS di pengaturan browser.';
      else if (err.code === 2) msg = 'GPS tidak tersedia. Pastikan lokasi perangkat diaktifkan.';
      else if (err.code === 3) msg = 'Waktu mendapatkan lokasi habis. Coba lagi.';
      updateGPSStatus('error', '❌ ' + msg, null);
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 }
  );
}

function updateGPSStatus(type, label, detail) {
  const box = el('gps-status-box');
  if (!box) return;
  box.className = `gps-status-box ${type}`;
  const icon = type === 'ok' ? '📍' : type === 'error' ? '🚫' : '📡';
  box.innerHTML = `<span class="gps-icon">${icon}</span>
    <div>
      <div class="gps-label">${label}</div>
      ${detail ? `<div class="gps-detail">${detail}</div>` : ''}
    </div>`;
}

async function submitAbsensi() {
  hideAlert('absensi-modal-alert');

  if (APP.settings.wajibFoto && !APP.capturedPhoto) {
    showAlert('absensi-modal-alert', 'Foto wajah wajib diambil terlebih dahulu.', 'danger');
    return;
  }

  if (APP.settings.wajibGPS) {
    if (!APP.lastLocation) {
      showAlert('absensi-modal-alert', 'Lokasi GPS belum diperoleh. Tunggu sebentar atau aktifkan GPS.', 'warning');
      return;
    }
    const lat = APP.lastLocation.coords.latitude;
    const lng = APP.lastLocation.coords.longitude;
    const dist = haversineDistance(lat, lng, APP.settings.lokasiLat, APP.settings.lokasiLng);
    if (dist > APP.settings.radiusMeters) {
      showAlert('absensi-modal-alert', `Anda berada ${Math.round(dist)} m dari sekolah. Radius yang diizinkan: ${APP.settings.radiusMeters} m.`, 'danger');
      return;
    }
  }

  setLoading('btn-submit-absensi', true);
  try {
    const now = new Date();
    const today = formatDate(now);
    const waktu = formatTime(now);
    const jadwal = getJadwalHariIni(APP.currentUser?.jadwal_piket);
    const [bh, bm] = jadwal.batasMasuk.split(':').map(Number);
    const batasMasuk = new Date();
    batasMasuk.setHours(bh, bm, 0, 0);
    const status = APP.absensiMode === 'masuk' && now > batasMasuk ? 'terlambat' : 'hadir';

    const koordinat = APP.lastLocation
      ? `${APP.lastLocation.coords.latitude.toFixed(6)},${APP.lastLocation.coords.longitude.toFixed(6)}`
      : null;

    const res = await apiFetch('/api/absensi', {
      method: 'POST',
      body: JSON.stringify({
        mode: APP.absensiMode,
        tanggal: today,
        waktu,
        status,
        foto: APP.capturedPhoto,
        koordinat,
      }),
    });

    await syncFromServer(false);
    closeAbsensiModal();
    renderAbsensiGuru();
    showToast(
      APP.absensiMode === 'masuk'
        ? `✅ Absen masuk tersimpan di server: ${res.record.jamMasuk}`
        : `✅ Absen pulang tersimpan di server: ${res.record.jamPulang}`,
      'success',
      4000
    );
  } catch (err) {
    showAlert('absensi-modal-alert', `Gagal menyimpan ke database pusat: ${err.message}`, 'danger');
  } finally {
    setLoading('btn-submit-absensi', false);
  }
}

// ============================================================
// 8. IZIN GURU
// ============================================================
function renderIzinGuru() {
  const izinList = (APP.data.izinRequests || [])
    .filter((r) => r.guruId === APP.currentUser?.id)
    .sort((a, b) => (b.tanggal || '').localeCompare(a.tanggal || ''));

  const listEl = el('izin-riwayat-list');
  listEl.innerHTML = izinList.slice(0, 15).map((r) => `
    <div class="riwayat-card ${r.status === 'disetujui' ? 'hadir' : r.status === 'ditolak' ? 'alpha' : 'izin'}">
      <div class="riwayat-card-header">
        <span class="riwayat-date">${formatDateIndo(r.tanggal)} · ${escapeHtml(r.jenis)}</span>
        <span class="badge badge-${r.status === 'disetujui' ? 'success' : r.status === 'ditolak' ? 'danger' : 'warning'}">${ucfirst(r.status)}</span>
      </div>
      <div class="riwayat-detail">${escapeHtml(r.keterangan)}</div>
    </div>`).join('') || '<p class="text-muted text-center p-2">Belum ada pengajuan izin.</p>';
}

function selectIzinType(type) {
  document.querySelectorAll('.izin-type-btn').forEach((b) => b.classList.remove('selected'));
  document.querySelectorAll(`[data-izin-type="${type}"]`).forEach((b) => b.classList.add('selected'));
  el('input-izin-type').value = type;
}

async function submitIzin() {
  hideAlert('izin-alert');
  const jenis = el('input-izin-type').value;
  const tanggal = el('input-izin-tanggal').value;
  const keterangan = el('input-izin-keterangan').value.trim();

  if (!jenis) { showAlert('izin-alert', 'Pilih jenis izin.', 'warning'); return; }
  if (!tanggal) { showAlert('izin-alert', 'Pilih tanggal izin.', 'warning'); return; }
  if (!keterangan) { showAlert('izin-alert', 'Isi keterangan izin.', 'warning'); return; }

  try {
    await apiFetch('/api/izin', {
      method: 'POST',
      body: JSON.stringify({ jenis, tanggal, keterangan }),
    });

    el('input-izin-type').value = '';
    el('input-izin-tanggal').value = '';
    el('input-izin-keterangan').value = '';
    document.querySelectorAll('.izin-type-btn').forEach((b) => b.classList.remove('selected'));

    await syncFromServer(false);
    showAlert('izin-alert', 'Pengajuan izin tersimpan di database pusat. Menunggu persetujuan admin.', 'success');
    showToast('Pengajuan izin terkirim.', 'success');
  } catch (err) {
    showAlert('izin-alert', `Gagal mengirim izin: ${err.message}`, 'danger');
  }
}

// ============================================================
// 9. RIWAYAT GURU
// ============================================================
function renderRiwayatGuru() {
  const records = APP.data.absensiRecords || [];
  const guruId = APP.currentUser?.id;
  const filterBulan = el('filter-riwayat-bulan')?.value || '';

  const my = records
    .filter((r) => r.guruId === guruId && (!filterBulan || r.tanggal.startsWith(filterBulan)))
    .sort((a, b) => b.tanggal.localeCompare(a.tanggal));

  const listEl = el('riwayat-guru-list');
  listEl.innerHTML = my.map((r) => `
    <div class="riwayat-card ${r.status}">
      <div class="riwayat-card-header">
        <span class="riwayat-date">${formatDateIndo(r.tanggal)}</span>
        <span class="badge badge-${statusBadge(r.status)}">${ucfirst(r.status)}</span>
      </div>
      <div class="riwayat-detail">
        Masuk: <strong>${r.jamMasuk || '-'}</strong> &nbsp;·&nbsp; Pulang: <strong>${r.jamPulang || '-'}</strong>
        ${r.koordinat ? `<br>📍 ${r.koordinat}` : ''}
      </div>
    </div>`).join('') || '<p class="text-muted text-center p-2">Tidak ada data.</p>';
}

// ============================================================
// 10. PROFIL GURU
// ============================================================
function renderProfilGuru() {
  const u = APP.currentUser || {};
  el('profil-nama').textContent = u.nama || '-';
  el('profil-pir').textContent = u.pir || '-';
  el('profil-jk').textContent = u.jenis_kelamin || '-';
  el('profil-jabatan').textContent = u.jabatan || '-';
  el('profil-mapel').textContent = u.mapel || '-';
  el('profil-nohp').textContent = u.no_hp || '-';
  el('profil-email').textContent = u.email || '-';
  el('profil-piket').textContent = u.jadwal_piket ? 'Guru Piket' : 'Non-Piket (Reguler)';
  el('profil-status').textContent = ucfirst(u.status_aktif || 'aktif');
  el('profil-username').textContent = u.username || '-';
}

async function changePasswordGuru() {
  hideAlert('profil-alert');
  const lama = el('input-pw-lama').value;
  const baru = el('input-pw-baru').value;
  const konfirmasi = el('input-pw-konfirmasi').value;

  if (baru.length < 6) {
    showAlert('profil-alert', 'Password baru minimal 6 karakter.', 'warning');
    return;
  }
  if (baru !== konfirmasi) {
    showAlert('profil-alert', 'Konfirmasi password tidak cocok.', 'danger');
    return;
  }

  try {
    await apiFetch('/api/auth', {
      method: 'POST',
      body: JSON.stringify({
        action: 'change-password',
        oldPassword: lama,
        newPassword: baru,
      }),
    });
    showAlert('profil-alert', 'Password berhasil diubah di database pusat.', 'success');
    el('input-pw-lama').value = '';
    el('input-pw-baru').value = '';
    el('input-pw-konfirmasi').value = '';
    showToast('Password diperbarui.', 'success');
  } catch (err) {
    showAlert('profil-alert', err.message || 'Gagal mengubah password.', 'danger');
  }
}

// ============================================================
// 11. ADMIN PAGES
// ============================================================
function initAdmin() {
  el('admin-sidebar-name').textContent = APP.currentUser?.nama || 'Administrator';
  navigateAdmin('dashboard-admin');
}

function navigateAdmin(section) {
  document.querySelectorAll('#page-admin .nav-item').forEach((n) => n.classList.remove('active'));
  document.querySelectorAll('#page-admin .section-view').forEach((s) => s.classList.remove('active'));

  const sectionEl = el(section);
  if (sectionEl) sectionEl.classList.add('active');
  document.querySelectorAll(`[data-admin-nav="${section}"]`).forEach((n) => n.classList.add('active'));

  closeSidebar('admin-sidebar');
  APP.currentSection = section;
  el('admin-mobile-title').textContent = sectionLabels[section] || 'Admin';

  if (section === 'dashboard-admin') renderDashboardAdmin();
  if (section === 'admin-guru') renderAdminGuru();
  if (section === 'admin-absensi') renderAdminAbsensi();
  if (section === 'admin-izin') renderAdminIzin();
  if (section === 'admin-laporan') renderAdminLaporan();
  if (section === 'admin-pengaturan') renderAdminPengaturan();
  if (section === 'admin-jadwal') renderAdminJadwal();
  if (section === 'admin-log') renderAdminLog();

  if (Date.now() - APP.lastSyncTriggerMs > 3000) {
    syncFromServer(false);
  }
}

const sectionLabels = {
  'dashboard-admin': 'Dashboard',
  'admin-guru': 'Daftar Guru',
  'admin-absensi': 'Rekap Absensi',
  'admin-izin': 'Pengajuan Izin',
  'admin-laporan': 'Laporan & Ekspor',
  'admin-pengaturan': 'Pengaturan',
  'admin-jadwal': 'Jadwal Piket',
  'admin-log': 'Log Aktivitas',
};

function renderDashboardAdmin() {
  const records = APP.data.absensiRecords || [];
  const guru = APP.data.guruList || [];
  const today = formatDate();
  const todayRecs = records.filter((r) => r.tanggal === today);

  el('admin-stat-guru').textContent = guru.length;
  el('admin-stat-hadir-today').textContent = todayRecs.filter((r) => r.status === 'hadir' || r.status === 'terlambat').length;
  el('admin-stat-izin-today').textContent = todayRecs.filter((r) => r.status === 'izin').length;
  const activeGuru = guru.filter((g) => g.status_aktif !== 'nonaktif');
  el('admin-stat-alpha-today').textContent = Math.max(
    0,
    activeGuru.length - todayRecs.length + todayRecs.filter((r) => r.status === 'alpha').length
  );

  updateSyncUI();
  renderBarChart();
  renderAdminTodayTable(todayRecs, guru);
}

function renderBarChart() {
  const records = APP.data.absensiRecords || [];
  const months = [];
  const now = new Date();
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({
      label: ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des'][d.getMonth()],
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
    });
  }

  const maxCount = Math.max(
    ...months.map((m) => records.filter((r) => r.tanggal.startsWith(m.key) && (r.status === 'hadir' || r.status === 'terlambat')).length),
    1
  );

  const chartEl = el('admin-bar-chart');
  if (!chartEl) return;
  chartEl.innerHTML = months.map((m) => {
    const count = records.filter((r) => r.tanggal.startsWith(m.key) && (r.status === 'hadir' || r.status === 'terlambat')).length;
    const pct = Math.round((count / maxCount) * 100);
    return `<div class="bar-item">
      <div class="bar-value">${count}</div>
      <div class="bar-fill" style="height:${pct}%;background:var(--primary);"></div>
      <div class="bar-label">${m.label}</div>
    </div>`;
  }).join('');
}

function renderAdminTodayTable(todayRecs, guru) {
  const tbody = el('today-absensi-tbody');
  const cardList = el('today-absensi-cards');
  if (!tbody && !cardList) return;

  const rows = guru.map((g) => {
    const rec = todayRecs.find((r) => r.guruId === g.id);
    const status = rec ? rec.status : 'alpha';
    const masuk = rec?.jamMasuk || '-';
    const pulang = rec?.jamPulang || '-';
    return { g, status, masuk, pulang };
  });

  if (tbody) {
    tbody.innerHTML = rows.map(({ g, status, masuk, pulang }) => `
      <tr>
        <td><strong>${escapeHtml(g.nama)}</strong><br><small class="text-muted">${escapeHtml(g.mapel)}</small></td>
        <td>${masuk}</td>
        <td>${pulang}</td>
        <td><span class="badge badge-${statusBadge(status)}">${ucfirst(status)}</span></td>
      </tr>`).join('') || '<tr><td colspan="4" class="text-center text-muted" style="padding:1.5rem">Belum ada data guru di database pusat.</td></tr>';
  }

  if (cardList) {
    cardList.innerHTML = rows.map(({ g, status, masuk, pulang }) => `
      <div class="guru-card">
        <div class="guru-avatar">${escapeHtml((g.nama || 'G')[0])}</div>
        <div class="guru-info">
          <div class="guru-name">${escapeHtml(g.nama)}</div>
          <div class="guru-nip">${escapeHtml(g.mapel)} · Masuk: ${masuk} · Pulang: ${pulang}</div>
        </div>
        <span class="badge badge-${statusBadge(status)}">${ucfirst(status)}</span>
      </div>`).join('') || '<p class="text-muted text-center p-2">Belum ada data guru di database pusat.</p>';
  }
}

function renderAdminGuru() {
  const guru = APP.data.guruList || [];
  const tbody = el('guru-list-tbody');
  const cardList = el('guru-list-cards');

  if (tbody) {
    tbody.innerHTML = guru.map((g) => `
      <tr>
        <td><strong>${escapeHtml(g.nama)}</strong><br><small class="text-muted">${escapeHtml(g.jabatan || '')}</small></td>
        <td>${escapeHtml(g.pir || '-')}</td>
        <td>${escapeHtml(g.mapel)}</td>
        <td>${escapeHtml(g.username)}</td>
        <td>
          <span class="badge badge-${g.status_aktif === 'aktif' ? 'success' : 'secondary'}">${escapeHtml(g.status_aktif || 'aktif')}</span>
        </td>
        <td>
          <button class="btn btn-sm btn-outline" onclick="editGuruModal('${g.id}')">✏️ Edit</button>
          <button class="btn btn-sm btn-danger" onclick="deleteGuru('${g.id}')">🗑️</button>
        </td>
      </tr>`).join('') || '<tr><td colspan="6" class="text-center text-muted" style="padding:1.5rem">Belum ada data guru.</td></tr>';
  }

  if (cardList) {
    cardList.innerHTML = guru.map((g) => `
      <div class="guru-card">
        <div class="guru-avatar">${escapeHtml((g.nama || 'G')[0])}</div>
        <div class="guru-info">
          <div class="guru-name">${escapeHtml(g.nama)}</div>
          <div class="guru-nip">PIR: ${escapeHtml(g.pir || '-')} · ${escapeHtml(g.mapel)}</div>
          <div class="guru-nip">${escapeHtml(g.jabatan || '')} ${g.no_hp ? '· ' + escapeHtml(g.no_hp) : ''}</div>
        </div>
        <div style="display:flex;gap:0.4rem;flex-shrink:0;flex-direction:column;align-items:flex-end;">
          <span class="badge badge-${g.status_aktif === 'aktif' ? 'success' : 'secondary'}">${escapeHtml(g.status_aktif || 'aktif')}</span>
          <div style="display:flex;gap:0.4rem">
            <button class="btn btn-sm btn-outline" onclick="editGuruModal('${g.id}')">✏️</button>
            <button class="btn btn-sm btn-danger" onclick="deleteGuru('${g.id}')">🗑️</button>
          </div>
        </div>
      </div>`).join('') || '<p class="text-muted text-center p-2">Belum ada data guru.</p>';
  }
}

async function deleteGuru(id) {
  if (!confirm('Hapus data guru ini dari database pusat?')) return;
  try {
    await apiFetch(`/api/guru?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    await syncFromServer(false);
    showToast('Data guru dihapus dari database pusat.', 'info');
  } catch (err) {
    showToast(`Gagal menghapus guru: ${err.message}`, 'error');
  }
}

function editGuruModal(id) {
  const guru = APP.data.guruList || [];
  const g = guru.find((x) => x.id === id);
  if (!g) return;
  el('edit-guru-id').value = g.id;
  el('edit-guru-nama').value = g.nama || '';
  el('edit-guru-pir').value = g.pir || '';
  el('edit-guru-jk').value = g.jenis_kelamin || '';
  el('edit-guru-jabatan').value = g.jabatan || '';
  el('edit-guru-mapel').value = g.mapel || '';
  el('edit-guru-nohp').value = g.no_hp || '';
  el('edit-guru-email').value = g.email || '';
  el('edit-guru-piket').value = g.jadwal_piket ? 'true' : 'false';
  el('edit-guru-status').value = g.status_aktif || 'aktif';
  el('edit-guru-username').value = g.username || '';
  el('edit-guru-password').value = '';
  el('modal-edit-guru').classList.add('show');
}

function addGuruNew() {
  el('edit-guru-id').value = '';
  el('edit-guru-nama').value = '';
  el('edit-guru-pir').value = '';
  el('edit-guru-jk').value = '';
  el('edit-guru-jabatan').value = '';
  el('edit-guru-mapel').value = '';
  el('edit-guru-nohp').value = '';
  el('edit-guru-email').value = '';
  el('edit-guru-piket').value = 'false';
  el('edit-guru-status').value = 'aktif';
  el('edit-guru-username').value = '';
  el('edit-guru-password').value = '';
  el('modal-edit-guru').classList.add('show');
}

async function saveGuruForm() {
  const id = el('edit-guru-id').value;
  const payload = {
    id: id || undefined,
    nama: el('edit-guru-nama').value.trim(),
    pir: el('edit-guru-pir').value.trim(),
    jenis_kelamin: el('edit-guru-jk').value,
    jabatan: el('edit-guru-jabatan').value.trim(),
    mapel: el('edit-guru-mapel').value.trim(),
    no_hp: el('edit-guru-nohp').value.trim(),
    email: el('edit-guru-email').value.trim(),
    jadwal_piket: el('edit-guru-piket').value === 'true',
    status_aktif: el('edit-guru-status').value || 'aktif',
    username: el('edit-guru-username').value.trim(),
    password: el('edit-guru-password').value,
  };

  if (!payload.nama || !payload.username) {
    showToast('Nama dan username wajib diisi.', 'error');
    return;
  }

  try {
    await apiFetch('/api/guru', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(payload),
    });
    el('modal-edit-guru').classList.remove('show');
    await syncFromServer(false);
    showToast(id ? 'Data guru diperbarui di database pusat.' : 'Guru baru ditambahkan ke database pusat.', 'success');
  } catch (err) {
    showToast(`Gagal menyimpan data guru: ${err.message}`, 'error', 4500);
  }
}

function renderAdminAbsensi() {
  const records = APP.data.absensiRecords || [];
  const filterTgl = el('filter-absensi-tgl')?.value;
  const filterStatus = el('filter-absensi-status')?.value || '';

  const filtered = records
    .filter((r) => (!filterTgl || r.tanggal === filterTgl) && (!filterStatus || r.status === filterStatus))
    .sort((a, b) => b.tanggal.localeCompare(a.tanggal))
    .slice(0, 150);

  const tbody = el('admin-absensi-tbody');
  const cardList = el('admin-absensi-cards');

  if (tbody) {
    tbody.innerHTML = filtered.map((r) => `
      <tr>
        <td>${formatDateIndo(r.tanggal)}</td>
        <td><strong>${escapeHtml(r.guruNama)}</strong></td>
        <td>${r.jamMasuk || '-'}</td>
        <td>${r.jamPulang || '-'}</td>
        <td><span class="badge badge-${statusBadge(r.status)}">${ucfirst(r.status)}</span></td>
        <td>${r.koordinat ? `<a href="https://maps.google.com/?q=${r.koordinat}" target="_blank" rel="noopener">📍 Lihat</a>` : '-'}</td>
        <td style="white-space:nowrap">
          <button class="btn btn-sm btn-outline" onclick="detailAbsensi('${r.id}')" title="Detail">👁️</button>
          <button class="btn btn-sm btn-primary" onclick="editAbsensi('${r.id}')" title="Edit">✏️</button>
          <button class="btn btn-sm btn-danger" onclick="hapusAbsensi('${r.id}')" title="Hapus">🗑️</button>
        </td>
      </tr>`).join('') || '<tr><td colspan="7" class="text-center text-muted" style="padding:1.5rem">Tidak ada data.</td></tr>';
  }

  if (cardList) {
    cardList.innerHTML = filtered.map((r) => `
      <div class="riwayat-card ${r.status}">
        <div class="riwayat-card-header">
          <span class="riwayat-date">${escapeHtml(r.guruNama)}</span>
          <span class="badge badge-${statusBadge(r.status)}">${ucfirst(r.status)}</span>
        </div>
        <div class="riwayat-detail">${formatDateIndo(r.tanggal)} · Masuk: ${r.jamMasuk || '-'} · Pulang: ${r.jamPulang || '-'}</div>
        <div style="display:flex;gap:0.5rem;margin-top:0.5rem">
          <button class="btn btn-sm btn-outline" onclick="detailAbsensi('${r.id}')">👁️ Detail</button>
          <button class="btn btn-sm btn-primary" onclick="editAbsensi('${r.id}')">✏️ Edit</button>
          <button class="btn btn-sm btn-danger" onclick="hapusAbsensi('${r.id}')">🗑️</button>
        </div>
      </div>`).join('') || '<p class="text-muted text-center p-2">Tidak ada data.</p>';
  }
}

function renderAdminIzin() {
  const list = APP.data.izinRequests || [];
  const tbody = el('admin-izin-tbody');
  const cardList = el('admin-izin-cards');

  const rows = [...list].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  if (tbody) {
    tbody.innerHTML = rows.map((r) => `
      <tr>
        <td><strong>${escapeHtml(r.guruNama)}</strong></td>
        <td>${formatDateIndo(r.tanggal)}</td>
        <td>${escapeHtml(r.jenis)}</td>
        <td>${escapeHtml(r.keterangan)}</td>
        <td><span class="badge badge-${r.status === 'disetujui' ? 'success' : r.status === 'ditolak' ? 'danger' : 'warning'}">${ucfirst(r.status)}</span></td>
        <td>
          ${r.status === 'menunggu' ? `
            <button class="btn btn-sm btn-success" onclick="approveIzin('${r.id}',true)">✅</button>
            <button class="btn btn-sm btn-danger" onclick="approveIzin('${r.id}',false)">❌</button>
          ` : '-'}
        </td>
      </tr>`).join('') || '<tr><td colspan="6" class="text-center text-muted" style="padding:1.5rem">Tidak ada pengajuan.</td></tr>';
  }

  if (cardList) {
    cardList.innerHTML = rows.map((r) => `
      <div class="riwayat-card ${r.status === 'disetujui' ? 'hadir' : r.status === 'ditolak' ? 'alpha' : 'izin'}">
        <div class="riwayat-card-header">
          <span class="riwayat-date">${escapeHtml(r.guruNama)} · ${escapeHtml(r.jenis)}</span>
          <span class="badge badge-${r.status === 'disetujui' ? 'success' : r.status === 'ditolak' ? 'danger' : 'warning'}">${ucfirst(r.status)}</span>
        </div>
        <div class="riwayat-detail">${formatDateIndo(r.tanggal)} · ${escapeHtml(r.keterangan)}</div>
        ${r.status === 'menunggu' ? `
          <div style="margin-top:0.5rem;display:flex;gap:0.5rem;">
            <button class="btn btn-sm btn-success" onclick="approveIzin('${r.id}',true)">✅ Setujui</button>
            <button class="btn btn-sm btn-danger" onclick="approveIzin('${r.id}',false)">❌ Tolak</button>
          </div>` : ''}
      </div>`).join('') || '<p class="text-muted text-center p-2">Tidak ada pengajuan.</p>';
  }
}

async function approveIzin(id, approved) {
  try {
    await apiFetch('/api/izin', {
      method: 'PATCH',
      body: JSON.stringify({ id, approved }),
    });
    await syncFromServer(false);
    showToast(approved ? 'Izin disetujui & tersimpan di database pusat.' : 'Izin ditolak.', approved ? 'success' : 'info');
  } catch (err) {
    showToast(`Gagal memproses izin: ${err.message}`, 'error');
  }
}

function renderAdminLaporan() {
  const records = APP.data.absensiRecords || [];
  const now = new Date();
  const monthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const thisMonth = records.filter((r) => r.tanggal.startsWith(monthStr));

  el('laporan-total-hadir').textContent = thisMonth.filter((r) => r.status === 'hadir' || r.status === 'terlambat').length;
  el('laporan-total-izin').textContent = thisMonth.filter((r) => r.status === 'izin').length;
  el('laporan-total-alpha').textContent = thisMonth.filter((r) => r.status === 'alpha').length;
  el('laporan-total-terlambat').textContent = thisMonth.filter((r) => r.status === 'terlambat').length;
}

// ============================================================
// 12. EXCEL EXPORT & MICROSOFT EXCEL ONLINE (GRAPH API)
// ============================================================
function exportExcel(type = 'all') {
  const records = APP.data.absensiRecords || [];
  const guru = APP.data.guruList || [];
  const now = new Date();

  let data = records;
  if (type === 'today') {
    data = records.filter((r) => r.tanggal === formatDate());
  } else if (type === 'month') {
    const ms = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    data = records.filter((r) => r.tanggal.startsWith(ms));
  }

  data = [...data].sort((a, b) => b.tanggal.localeCompare(a.tanggal));

  const header = ['Tanggal', 'Nama Guru', 'PIR', 'Jenis Kelamin', 'Jabatan', 'Mata Pelajaran', 'No HP', 'Jam Masuk', 'Jam Pulang', 'Status', 'Koordinat'];
  const rows = data.map((r) => {
    const g = guru.find((x) => x.id === r.guruId);
    return [
      r.tanggal,
      `"${(r.guruNama || '').replace(/"/g, '""')}"`,
      g?.pir || '',
      `"${(g?.jenis_kelamin || '').replace(/"/g, '""')}"`,
      `"${(g?.jabatan || '').replace(/"/g, '""')}"`,
      `"${(g?.mapel || '').replace(/"/g, '""')}"`,
      g?.no_hp || '',
      r.jamMasuk || '',
      r.jamPulang || '',
      r.status,
      r.koordinat || '',
    ].join(',');
  });

  const csv = [header.join(','), ...rows].join('\n');
  const BOM = '\uFEFF';
  const blob = new Blob([BOM + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Absensi_AnNamiroh_${formatDate()}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast('File Excel (CSV) berhasil diunduh.', 'success');
}

function exportPDF() {
  window.print();
}

async function syncToExcelOnline() {
  try {
    showToast('Menyinkronkan ke Microsoft Excel Online...', 'info');
    const res = await apiFetch('/api/excel', { method: 'POST' });
    await syncFromServer(false);
    showToast(
      `Berhasil sinkron ke Excel Online (${res.counts?.absensi || 0} absensi, ${res.counts?.guru || 0} guru).`,
      'success',
      4500
    );
  } catch (err) {
    showToast(err.message || 'Sinkronisasi Excel Online belum tersedia.', 'warning', 5000);
  }
}

// ============================================================
// 13. ADMIN PENGATURAN
// ============================================================
function renderAdminPengaturan() {
  const s = APP.settings;
  el('set-nama-sekolah').value = s.namaSekolah;
  el('set-lat').value = s.lokasiLat;
  el('set-lng').value = s.lokasiLng;
  el('set-radius').value = s.radiusMeters;
  el('set-jam-masuk-mulai').value = s.jamMasukMulai;
  el('set-jam-masuk-selesai').value = s.jamMasukSelesai;
  el('set-toleransi').value = s.toleransiMenitTerlambat;
  el('set-jam-pulang').value = s.jamPulang;
  el('set-wajib-foto').checked = s.wajibFoto;
  el('set-wajib-gps').checked = s.wajibGPS;
}

async function saveAdminSettings() {
  const payload = {
    namaSekolah: el('set-nama-sekolah').value.trim(),
    lokasiLat: parseFloat(el('set-lat').value) || 0,
    lokasiLng: parseFloat(el('set-lng').value) || 0,
    radiusMeters: parseInt(el('set-radius').value, 10) || 200,
    jamMasukMulai: el('set-jam-masuk-mulai').value,
    jamMasukSelesai: el('set-jam-masuk-selesai').value,
    toleransiMenitTerlambat: parseInt(el('set-toleransi').value, 10) || 15,
    jamPulang: el('set-jam-pulang').value,
    wajibFoto: el('set-wajib-foto').checked,
    wajibGPS: el('set-wajib-gps').checked,
  };

  try {
    await apiFetch('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    await syncFromServer(false);
    showToast('Pengaturan tersimpan di database pusat.', 'success');
  } catch (err) {
    showToast(`Gagal menyimpan pengaturan: ${err.message}`, 'error');
  }
}

function getLocationForAdmin() {
  if (!navigator.geolocation) { showToast('GPS tidak didukung.', 'error'); return; }
  showToast('Mendapatkan lokasi...', 'info');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      el('set-lat').value = pos.coords.latitude.toFixed(6);
      el('set-lng').value = pos.coords.longitude.toFixed(6);
      showToast(`Lokasi didapat: ${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`, 'success');
    },
    () => showToast('Gagal mendapatkan lokasi.', 'error'),
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

// ============================================================
// 13B. ADMIN ABSENSI CRUD (Detail, Edit, Hapus)
// ============================================================
function detailAbsensi(id) {
  const records = APP.data.absensiRecords || [];
  const guruList = APP.data.guruList || [];
  const r = records.find((x) => x.id === id);
  if (!r) return;
  const g = guruList.find((x) => x.id === r.guruId);
  const body = el('modal-detail-absensi-body');
  if (!body) return;

  body.innerHTML = `
    ${r.foto
      ? `<img src="${r.foto}" alt="Foto absensi" class="detail-photo">`
      : `<div class="alert alert-info mb-1"><span>📷</span><span>Tidak ada foto absensi tersimpan.</span></div>`}
    <div class="detail-grid">
      <div class="detail-item"><div class="detail-item-label">Nama Guru</div><div class="detail-item-val">${escapeHtml(r.guruNama)}</div></div>
      <div class="detail-item"><div class="detail-item-label">PIR</div><div class="detail-item-val">${escapeHtml(g?.pir || '-')}</div></div>
      <div class="detail-item"><div class="detail-item-label">Tanggal</div><div class="detail-item-val">${formatDateIndo(r.tanggal)}</div></div>
      <div class="detail-item"><div class="detail-item-label">Status</div><div class="detail-item-val"><span class="badge badge-${statusBadge(r.status)}">${ucfirst(r.status)}</span></div></div>
      <div class="detail-item"><div class="detail-item-label">Jam Masuk</div><div class="detail-item-val">${r.jamMasuk || '-'}</div></div>
      <div class="detail-item"><div class="detail-item-label">Jam Pulang</div><div class="detail-item-val">${r.jamPulang || '-'}</div></div>
      <div class="detail-item" style="grid-column:1 / -1">
        <div class="detail-item-label">Koordinat GPS</div>
        <div class="detail-item-val">${r.koordinat ? `${r.koordinat} &nbsp;<a href="https://maps.google.com/?q=${r.koordinat}" target="_blank" rel="noopener">📍 Buka Maps</a>` : '-'}</div>
      </div>
      ${r.keterangan ? `<div class="detail-item" style="grid-column:1 / -1"><div class="detail-item-label">Keterangan</div><div class="detail-item-val">${escapeHtml(r.keterangan)}</div></div>` : ''}
    </div>
  `;
  el('modal-detail-absensi').classList.add('show');
}

function editAbsensi(id) {
  const records = APP.data.absensiRecords || [];
  const r = records.find((x) => x.id === id);
  if (!r) return;
  el('edit-absensi-id').value = r.id;
  el('edit-absensi-nama').value = r.guruNama;
  el('edit-absensi-tanggal').value = r.tanggal;
  el('edit-absensi-masuk').value = r.jamMasuk || '';
  el('edit-absensi-pulang').value = r.jamPulang || '';
  el('edit-absensi-status').value = r.status || 'hadir';
  el('edit-absensi-keterangan').value = r.keterangan || '';
  el('modal-edit-absensi').classList.add('show');
}

async function saveEditAbsensi() {
  const id = el('edit-absensi-id').value;
  try {
    await apiFetch('/api/absensi', {
      method: 'PUT',
      body: JSON.stringify({
        id,
        jamMasuk: el('edit-absensi-masuk').value || null,
        jamPulang: el('edit-absensi-pulang').value || null,
        status: el('edit-absensi-status').value,
        keterangan: el('edit-absensi-keterangan').value.trim(),
      }),
    });
    el('modal-edit-absensi').classList.remove('show');
    await syncFromServer(false);
    showToast('Data absensi diperbarui di database pusat.', 'success');
  } catch (err) {
    showToast(`Gagal memperbarui absensi: ${err.message}`, 'error');
  }
}

async function hapusAbsensi(id) {
  if (!confirm('Yakin ingin menghapus data absensi ini dari database pusat?')) return;
  try {
    await apiFetch(`/api/absensi?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    await syncFromServer(false);
    showToast('Data absensi dihapus dari database pusat.', 'info');
  } catch (err) {
    showToast(`Gagal menghapus absensi: ${err.message}`, 'error');
  }
}

// ============================================================
// 13C. JADWAL PIKET
// ============================================================
function addMinutesToTime(timeStr, minsToAdd) {
  const [h, m] = (timeStr || '07:00').split(':').map(Number);
  const total = h * 60 + m + (minsToAdd || 0);
  const nh = Math.floor(total / 60) % 24;
  const nm = total % 60;
  return `${String(nh).padStart(2, '0')}:${String(nm).padStart(2, '0')}`;
}

function getJadwalHariIni(isPiket) {
  const hari = getDayName();
  const list = APP.data.jadwalPiket || [];
  const item = list.find((j) => j.hari === hari && j.aktif);
  if (item) {
    const slot = isPiket ? item.piket : item.nonPiket;
    return {
      masuk: slot.masuk,
      batasMasuk: addMinutesToTime(slot.masuk, APP.settings.toleransiMenitTerlambat),
      pulang: slot.pulang,
      label: isPiket ? 'Piket' : 'Non-Piket',
      hari,
    };
  }
  return {
    masuk: APP.settings.jamMasukMulai,
    batasMasuk: APP.settings.jamMasukSelesai,
    pulang: APP.settings.jamPulang,
    label: isPiket ? 'Piket' : 'Reguler',
    hari,
  };
}

function renderAdminJadwal() {
  const list = APP.data.jadwalPiket || [];
  const tbody = el('jadwal-tbody');
  const cardList = el('jadwal-cards');

  if (tbody) {
    tbody.innerHTML = list.map((j) => `
      <tr>
        <td><strong>${escapeHtml(j.hari)}</strong></td>
        <td>${j.piket?.masuk || '-'}</td>
        <td>${j.piket?.pulang || '-'}</td>
        <td>${j.nonPiket?.masuk || '-'}</td>
        <td>${j.nonPiket?.pulang || '-'}</td>
        <td>
          <button class="badge badge-${j.aktif ? 'success' : 'secondary'}" style="border:none;cursor:pointer" onclick="toggleJadwalAktif('${j.id}')" title="Klik untuk ubah status">
            ${j.aktif ? 'Aktif' : 'Nonaktif'}
          </button>
        </td>
        <td style="white-space:nowrap">
          <button class="btn btn-sm btn-outline" onclick="editJadwalModal('${j.id}')">✏️ Edit</button>
          <button class="btn btn-sm btn-danger" onclick="hapusJadwal('${j.id}')">🗑️</button>
        </td>
      </tr>`).join('') || '<tr><td colspan="7" class="text-center text-muted" style="padding:1.5rem">Belum ada jadwal.</td></tr>';
  }

  if (cardList) {
    cardList.innerHTML = list.map((j) => `
      <div class="riwayat-card ${j.aktif ? 'hadir' : 'alpha'}">
        <div class="riwayat-card-header">
          <span class="riwayat-date">${escapeHtml(j.hari)}</span>
          <span class="badge badge-${j.aktif ? 'success' : 'secondary'}" onclick="toggleJadwalAktif('${j.id}')" style="cursor:pointer">${j.aktif ? 'Aktif' : 'Nonaktif'}</span>
        </div>
        <div class="riwayat-detail">
          Piket: <strong>${j.piket?.masuk || '-'} – ${j.piket?.pulang || '-'}</strong><br>
          Non-Piket: <strong>${j.nonPiket?.masuk || '-'} – ${j.nonPiket?.pulang || '-'}</strong>
        </div>
        <div style="display:flex;gap:0.5rem;margin-top:0.5rem">
          <button class="btn btn-sm btn-outline" onclick="editJadwalModal('${j.id}')">✏️ Edit</button>
          <button class="btn btn-sm btn-danger" onclick="hapusJadwal('${j.id}')">🗑️</button>
        </div>
      </div>`).join('') || '<p class="text-muted text-center p-2">Belum ada jadwal.</p>';
  }
}

function addJadwalBaru() {
  el('edit-jadwal-id').value = '';
  el('edit-jadwal-hari').value = 'Senin';
  el('edit-jadwal-piket-masuk').value = '06:30';
  el('edit-jadwal-piket-pulang').value = '17:00';
  el('edit-jadwal-nonpiket-masuk').value = '06:45';
  el('edit-jadwal-nonpiket-pulang').value = '16:00';
  el('modal-jadwal').classList.add('show');
}

function editJadwalModal(id) {
  const list = APP.data.jadwalPiket || [];
  const j = list.find((x) => x.id === id);
  if (!j) return;
  el('edit-jadwal-id').value = j.id;
  el('edit-jadwal-hari').value = j.hari;
  el('edit-jadwal-piket-masuk').value = j.piket?.masuk || '06:30';
  el('edit-jadwal-piket-pulang').value = j.piket?.pulang || '17:00';
  el('edit-jadwal-nonpiket-masuk').value = j.nonPiket?.masuk || '06:45';
  el('edit-jadwal-nonpiket-pulang').value = j.nonPiket?.pulang || '16:00';
  el('modal-jadwal').classList.add('show');
}

async function saveJadwalForm() {
  const id = el('edit-jadwal-id').value;
  const payload = {
    id: id || undefined,
    hari: el('edit-jadwal-hari').value,
    piket: {
      masuk: el('edit-jadwal-piket-masuk').value || '06:30',
      pulang: el('edit-jadwal-piket-pulang').value || '17:00',
    },
    nonPiket: {
      masuk: el('edit-jadwal-nonpiket-masuk').value || '06:45',
      pulang: el('edit-jadwal-nonpiket-pulang').value || '16:00',
    },
  };

  try {
    await apiFetch('/api/jadwal', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(payload),
    });
    el('modal-jadwal').classList.remove('show');
    await syncFromServer(false);
    showToast('Jadwal piket tersimpan di database pusat.', 'success');
  } catch (err) {
    showToast(`Gagal menyimpan jadwal: ${err.message}`, 'error');
  }
}

async function toggleJadwalAktif(id) {
  try {
    await apiFetch('/api/jadwal', {
      method: 'PUT',
      body: JSON.stringify({ action: 'toggle', id }),
    });
    await syncFromServer(false);
    showToast('Status jadwal diperbarui.', 'info');
  } catch (err) {
    showToast(`Gagal mengubah status jadwal: ${err.message}`, 'error');
  }
}

async function hapusJadwal(id) {
  if (!confirm('Hapus jadwal ini?')) return;
  try {
    await apiFetch(`/api/jadwal?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    await syncFromServer(false);
    showToast('Jadwal dihapus.', 'info');
  } catch (err) {
    showToast(`Gagal menghapus jadwal: ${err.message}`, 'error');
  }
}

// ============================================================
// 13D. LOG AKTIVITAS
// ============================================================
function renderAdminLog() {
  const logs = APP.data.logAktivitas || [];
  const container = el('log-list');
  if (!container) return;
  container.innerHTML = logs.map((l) => {
    const dt = new Date(l.waktu);
    const timeStr = isNaN(dt.getTime()) ? l.waktu : dt.toLocaleString('id-ID');
    return `
      <div class="log-card">
        <div class="log-card-header">
          <span class="badge badge-info">${escapeHtml(l.aksi)}</span>
          <span class="log-card-time">${timeStr} · ${escapeHtml(l.user)}</span>
        </div>
        <div class="log-card-desc">${escapeHtml(l.keterangan)}</div>
      </div>`;
  }).join('') || '<div class="card"><div class="card-body text-center text-muted">Belum ada log aktivitas tercatat.</div></div>';
}

async function clearLog() {
  if (!confirm('Hapus semua log aktivitas dari database pusat?')) return;
  try {
    await apiFetch('/api/settings?target=log', { method: 'DELETE' });
    await syncFromServer(false);
    showToast('Log aktivitas dibersihkan.', 'info');
  } catch (err) {
    showToast(`Gagal menghapus log: ${err.message}`, 'error');
  }
}

// ============================================================
// 13E. LOGO MANAGEMENT
// ============================================================
function applyLogo() {
  const src = APP.settings?.customLogo || DEFAULT_LOGO;
  document.querySelectorAll('[data-app-logo]').forEach((img) => {
    img.src = src;
  });
}

function handleLogoUpload(event) {
  const file = event?.target?.files?.[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    showToast('File harus berupa gambar (PNG/JPG/WebP).', 'error');
    return;
  }
  if (file.size > 1500 * 1024) {
    showToast('Ukuran logo maksimal 1.5 MB.', 'error');
    return;
  }
  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      await apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ action: 'logo', customLogo: e.target.result }),
      });
      await syncFromServer(false);
      showToast('Logo sekolah berhasil disimpan ke database pusat.', 'success');
    } catch (err) {
      showToast(`Gagal menyimpan logo: ${err.message}`, 'error');
    }
  };
  reader.readAsDataURL(file);
}

async function resetLogo() {
  try {
    await apiFetch('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ action: 'logo', customLogo: null }),
    });
    const inp = el('input-logo-file');
    if (inp) inp.value = '';
    await syncFromServer(false);
    showToast('Logo dikembalikan ke default.', 'info');
  } catch (err) {
    showToast(`Gagal mereset logo: ${err.message}`, 'error');
  }
}

// ============================================================
// 13F. BACKUP & MIGRASI DATA AMAN (NON-DESTRUKTIF)
// ============================================================
function getLocalLegacyData() {
  return {
    guruList: store.get('guru_list') || [],
    absensiRecords: store.get('absensi_records') || [],
    izinRequests: store.get('izin_requests') || [],
    jadwalPiket: store.get('jadwal_piket') || [],
    settings: store.get('app_settings') || null,
  };
}

function downloadBackupJSON(source = 'central') {
  const payload = source === 'local'
    ? { source: 'localStorage', exportedAt: new Date().toISOString(), ...getLocalLegacyData() }
    : {
        source: 'central_database',
        exportedAt: new Date().toISOString(),
        guruList: APP.data.guruList,
        absensiRecords: APP.data.absensiRecords,
        izinRequests: APP.data.izinRequests,
        jadwalPiket: APP.data.jadwalPiket,
        settings: APP.settings,
        logAktivitas: APP.data.logAktivitas,
      };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Backup_Absensi_AnNamiroh_${source}_${formatDate()}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`Backup JSON (${source}) berhasil diunduh.`, 'success');
}

function openMigrasiModal() {
  APP.migrasiFilePayload = null;
  const inp = el('input-migrasi-file');
  if (inp) inp.value = '';
  const infoEl = el('migrasi-file-info');
  if (infoEl) infoEl.textContent = 'Opsional — jika tidak memilih file, sistem akan memigrasi data lokal dari browser ini.';

  const resBox = el('migrasi-result-box');
  if (resBox) resBox.style.display = 'none';

  const local = getLocalLegacyData();
  const sumEl = el('migrasi-local-summary');
  if (sumEl) {
    sumEl.innerHTML = `
      Guru lokal: <strong>${local.guruList.length}</strong> &nbsp;·&nbsp;
      Absensi lokal: <strong>${local.absensiRecords.length}</strong> &nbsp;·&nbsp;
      Izin lokal: <strong>${local.izinRequests.length}</strong> &nbsp;·&nbsp;
      Jadwal lokal: <strong>${local.jadwalPiket.length}</strong>
    `;
  }
  el('modal-migrasi').classList.add('show');
}

function handleMigrasiFileSelect(event) {
  const file = event?.target?.files?.[0];
  if (!file) {
    APP.migrasiFilePayload = null;
    return;
  }
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const parsed = JSON.parse(e.target.result);
      APP.migrasiFilePayload = parsed;
      const gLen = (parsed.guruList || []).length;
      const aLen = (parsed.absensiRecords || []).length;
      const iLen = (parsed.izinRequests || []).length;
      el('migrasi-file-info').textContent = `File siap: ${gLen} guru, ${aLen} absensi, ${iLen} izin.`;
    } catch {
      APP.migrasiFilePayload = null;
      showToast('File JSON backup tidak valid.', 'error');
    }
  };
  reader.readAsText(file);
}

async function runSafeMigration() {
  const payload = APP.migrasiFilePayload || getLocalLegacyData();
  const totalItems =
    (payload.guruList?.length || 0) +
    (payload.absensiRecords?.length || 0) +
    (payload.izinRequests?.length || 0) +
    (payload.jadwalPiket?.length || 0);

  if (totalItems === 0) {
    showAlert('migrasi-result-box', 'Tidak ada data lokal atau file backup yang dapat dimigrasi.', 'warning');
    return;
  }

  setLoading('btn-run-migrasi', true);
  try {
    const res = await apiFetch('/api/migrate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const s = res.summary || {};
    await syncFromServer(false);
    showAlert(
      'migrasi-result-box',
      `Migrasi aman selesai! Ditambahkan: +${s.guruInserted || 0} guru, +${s.absensiInserted || 0} absensi, +${s.izinInserted || 0} izin, +${s.jadwalInserted || 0} jadwal (data yang sudah ada di pusat dipertahankan).`,
      'success'
    );
    showToast('Migrasi data ke database pusat berhasil.', 'success');
  } catch (err) {
    showAlert('migrasi-result-box', `Migrasi gagal: ${err.message}`, 'danger');
  } finally {
    setLoading('btn-run-migrasi', false);
  }
}

// ============================================================
// 14. SIDEBAR HELPERS
// ============================================================
function openSidebar(id) {
  el(id).classList.add('open');
  el(id + '-overlay')?.classList.add('show');
  document.body.style.overflow = 'hidden';
}

function closeSidebar(id) {
  el(id)?.classList.remove('open');
  el(id + '-overlay')?.classList.remove('show');
  document.body.style.overflow = '';
}

// ============================================================
// 15. PWA INSTALL
// ============================================================
function initPWA() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    APP.deferredInstallPrompt = e;
    el('install-banner')?.classList.remove('hidden');
  });

  window.addEventListener('appinstalled', () => {
    el('install-banner')?.classList.add('hidden');
    showToast('Aplikasi berhasil dipasang!', 'success');
  });
}

function installApp() {
  if (APP.deferredInstallPrompt) {
    APP.deferredInstallPrompt.prompt();
    APP.deferredInstallPrompt.userChoice.then((choice) => {
      if (choice.outcome === 'accepted') showToast('Memasang aplikasi...', 'success');
      APP.deferredInstallPrompt = null;
      el('install-banner')?.classList.add('hidden');
    });
  }
}

// ============================================================
// 16. SERVICE WORKER REGISTRATION
// ============================================================
function registerSW() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        reg.update().catch(() => {});
        console.log('[SW] Registered');
      })
      .catch((err) => console.warn('[SW] Registration failed:', err));
  }
}

// ============================================================
// 17. SET MONTH FILTER DEFAULT
// ============================================================
function initFilters() {
  const now = new Date();
  const monthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const filterBulan = el('filter-riwayat-bulan');
  if (filterBulan) filterBulan.value = monthStr;
  const filterTgl = el('filter-absensi-tgl');
  if (filterTgl) filterTgl.value = formatDate();
}

// ============================================================
// 18. INIT & LIFECYCLE SYNC LISTENERS
// ============================================================
document.addEventListener('DOMContentLoaded', async () => {
  applyLogo();
  initFilters();
  initLogin();
  initPWA();
  registerSW();

  const health = await checkServerHealth();
  const savedSession = store.get(SESSION_KEY);

  if (savedSession && savedSession.token && health?.database?.connected) {
    APP.authToken = savedSession.token;
    APP.currentUser = savedSession.user;
    APP.currentRole = savedSession.role;

    const synced = await syncFromServer(false);
    if (synced) {
      initRealtimeAndPolling();
      if (APP.currentRole === 'admin') {
        initAdmin();
        showPage('page-admin');
      } else {
        initGuru();
        showPage('page-guru');
      }
    } else {
      showPage('page-login');
    }
  } else {
    showPage('page-login');
  }

  const tglInput = el('input-izin-tanggal');
  if (tglInput) tglInput.min = formatDate();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && APP.authToken) {
    syncFromServer(false);
  }
});

window.addEventListener('focus', () => {
  if (APP.authToken && Date.now() - APP.lastSyncTriggerMs > 3000) {
    syncFromServer(false);
  }
});

window.addEventListener('online', () => {
  checkServerHealth();
  if (APP.authToken) syncFromServer(false);
});

// ============================================================
// 19. GLOBAL EXPORTS (Vite ES Module)
// ============================================================
Object.assign(window, {
  handleLogout,
  syncFromServer,
  syncToExcelOnline,
  downloadBackupJSON,
  openMigrasiModal,
  handleMigrasiFileSelect,
  runSafeMigration,
  navigateGuru,
  openAbsensiModal,
  closeAbsensiModal,
  capturePhoto,
  retakePhoto,
  submitAbsensi,
  selectIzinType,
  submitIzin,
  renderRiwayatGuru,
  changePasswordGuru,
  navigateAdmin,
  addGuruNew,
  editGuruModal,
  deleteGuru,
  saveGuruForm,
  renderAdminAbsensi,
  detailAbsensi,
  editAbsensi,
  saveEditAbsensi,
  hapusAbsensi,
  renderAdminJadwal,
  addJadwalBaru,
  editJadwalModal,
  saveJadwalForm,
  toggleJadwalAktif,
  hapusJadwal,
  renderAdminLog,
  clearLog,
  handleLogoUpload,
  resetLogo,
  approveIzin,
  renderAdminIzin,
  exportExcel,
  exportPDF,
  saveAdminSettings,
  getLocationForAdmin,
  openSidebar,
  closeSidebar,
  installApp,
  el,
});
