'use strict';

function getGraphConfigStatus() {
  const tenantId = (process.env.AZURE_TENANT_ID || '').trim();
  const clientId = (process.env.AZURE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.AZURE_CLIENT_SECRET || '').trim();
  const driveId = (process.env.MS_DRIVE_ID || '').trim();
  const itemId = (process.env.MS_WORKBOOK_ITEM_ID || '').trim();
  const userUpn = (process.env.MS_USER_UPN || '').trim();
  const workbookPath = (process.env.MS_WORKBOOK_PATH || '').trim();

  const missingVars = [];
  if (!tenantId) missingVars.push('AZURE_TENANT_ID');
  if (!clientId) missingVars.push('AZURE_CLIENT_ID');
  if (!clientSecret) missingVars.push('AZURE_CLIENT_SECRET');

  const hasDriveTarget = Boolean(driveId && itemId);
  const hasUserPathTarget = Boolean(userUpn && workbookPath);
  if (!hasDriveTarget && !hasUserPathTarget) {
    missingVars.push('MS_DRIVE_ID + MS_WORKBOOK_ITEM_ID (atau MS_USER_UPN + MS_WORKBOOK_PATH)');
  }

  return {
    configured: missingVars.length === 0,
    missingVars,
    mode: hasDriveTarget ? 'drive_item' : hasUserPathTarget ? 'user_path' : 'unconfigured',
    targetLabel: hasDriveTarget
      ? `Drive ${driveId.slice(0, 8)}...`
      : hasUserPathTarget
      ? `${userUpn}:${workbookPath}`
      : 'Belum dikonfigurasi',
    tenantId,
    clientId,
    clientSecret,
    driveId,
    itemId,
    userUpn,
    workbookPath,
  };
}

async function getGraphToken(cfg) {
  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`;
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    scope: 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  });

  const resp = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    cache: 'no-store',
  });

  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Gagal mendapatkan token Microsoft Graph API.');
  }
  return data.access_token;
}

function getWorkbookBaseUrl(cfg) {
  if (cfg.mode === 'drive_item') {
    return `https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(cfg.driveId)}/items/${encodeURIComponent(cfg.itemId)}/workbook`;
  }
  const cleanPath = cfg.workbookPath.startsWith('/') ? cfg.workbookPath : `/${cfg.workbookPath}`;
  return `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(cfg.userUpn)}/drive/root:${encodeURI(cleanPath)}:/workbook`;
}

function columnLetter(colCount) {
  let n = colCount;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters || 'A';
}

async function graphRequest(url, token, options = {}) {
  const resp = await fetch(url, {
    ...options,
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await resp.text();
  let json = null;
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!resp.ok) {
    const msg = json?.error?.message || `Microsoft Graph error (${resp.status})`;
    throw new Error(msg);
  }
  return json;
}

async function writeWorksheetRows(baseUrl, token, sheetName, rows) {
  // Pastikan worksheet ada
  const sheetsRes = await graphRequest(`${baseUrl}/worksheets`, token, { method: 'GET' });
  const exists = (sheetsRes.value || []).some(
    (s) => s.name.toLowerCase() === sheetName.toLowerCase()
  );
  if (!exists) {
    await graphRequest(`${baseUrl}/worksheets/add`, token, {
      method: 'POST',
      body: JSON.stringify({ name: sheetName }),
    });
  }

  // Bersihkan isi sheet lama sebelum menulis data terbaru dari database pusat
  await graphRequest(
    `${baseUrl}/worksheets('${encodeURIComponent(sheetName)}')/range/clear`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({ applyTo: 'Contents' }),
    }
  );

  if (!rows || rows.length === 0) return;
  const colCount = rows[0].length;
  const endCol = columnLetter(colCount);
  const address = `A1:${endCol}${rows.length}`;

  await graphRequest(
    `${baseUrl}/worksheets('${encodeURIComponent(sheetName)}')/range(address='${address}')`,
    token,
    {
      method: 'PATCH',
      body: JSON.stringify({ values: rows }),
    }
  );
}

async function syncWorkbookToOneDrive({ guru, absensi, izin, jadwal }) {
  const cfg = getGraphConfigStatus();
  if (!cfg.configured) {
    const err = new Error(
      `Microsoft Graph API belum dikonfigurasi (${cfg.missingVars.join(', ')}).`
    );
    err.code = 'GRAPH_NOT_CONFIGURED';
    err.statusCode = 503;
    throw err;
  }

  const token = await getGraphToken(cfg);
  const baseUrl = getWorkbookBaseUrl(cfg);
  const guruMap = new Map((guru || []).map((g) => [g.id, g]));

  const absensiRows = [
    ['Tanggal', 'Nama Guru', 'PIR', 'Jenis Kelamin', 'Jabatan', 'Mata Pelajaran', 'No HP', 'Jam Masuk', 'Jam Pulang', 'Status', 'Koordinat', 'Keterangan'],
    ...(absensi || []).map((r) => {
      const g = guruMap.get(r.guruId);
      return [
        r.tanggal || '',
        r.guruNama || '',
        g?.pir || '',
        g?.jenis_kelamin || '',
        g?.jabatan || '',
        g?.mapel || '',
        g?.no_hp || '',
        r.jamMasuk || '',
        r.jamPulang || '',
        r.status || '',
        r.koordinat || '',
        r.keterangan || '',
      ];
    }),
  ];

  const guruRows = [
    ['ID', 'Nama', 'PIR', 'Jenis Kelamin', 'Jabatan', 'Mata Pelajaran', 'No HP', 'Email', 'Jadwal Piket', 'Status Aktif', 'Username'],
    ...(guru || []).map((g) => [
      g.id,
      g.nama,
      g.pir || '',
      g.jenis_kelamin || '',
      g.jabatan || '',
      g.mapel || '',
      g.no_hp || '',
      g.email || '',
      g.jadwal_piket ? 'Piket' : 'Non-Piket',
      g.status_aktif || 'aktif',
      g.username || '',
    ]),
  ];

  const izinRows = [
    ['ID', 'Nama Guru', 'Tanggal', 'Jenis Izin', 'Keterangan', 'Status', 'Diproses Oleh'],
    ...(izin || []).map((r) => [
      r.id,
      r.guruNama,
      r.tanggal,
      r.jenis,
      r.keterangan,
      r.status,
      r.reviewedBy || '',
    ]),
  ];

  const jadwalRows = [
    ['Hari', 'Piket Masuk', 'Piket Pulang', 'Non-Piket Masuk', 'Non-Piket Pulang', 'Status'],
    ...(jadwal || []).map((j) => [
      j.hari,
      j.piket?.masuk || '',
      j.piket?.pulang || '',
      j.nonPiket?.masuk || '',
      j.nonPiket?.pulang || '',
      j.aktif ? 'Aktif' : 'Nonaktif',
    ]),
  ];

  await writeWorksheetRows(baseUrl, token, 'Rekap_Absensi', absensiRows);
  await writeWorksheetRows(baseUrl, token, 'Data_Guru', guruRows);
  await writeWorksheetRows(baseUrl, token, 'Pengajuan_Izin', izinRows);
  await writeWorksheetRows(baseUrl, token, 'Jadwal_Piket', jadwalRows);

  return {
    ok: true,
    syncedAt: new Date().toISOString(),
    sheetsUpdated: ['Rekap_Absensi', 'Data_Guru', 'Pengajuan_Izin', 'Jadwal_Piket'],
    counts: {
      absensi: absensi.length,
      guru: guru.length,
      izin: izin.length,
      jadwal: jadwal.length,
    },
  };
}

module.exports = {
  getGraphConfigStatus,
  syncWorkbookToOneDrive,
};
