'use strict';

const { sendJson, sendError } = require('./_lib/http');
const { getSupabaseAdmin, writeLog } = require('./_lib/supabase');
const { requireAuth } = require('./_lib/auth');
const { getGraphConfigStatus, syncWorkbookToOneDrive } = require('./_lib/graph');
const { mapGuruRow, mapAbsensiRow, mapIzinRow, mapJadwalRow } = require('./_lib/mappers');

module.exports = async (req, res) => {
  const session = requireAuth(req, res, ['admin']);
  if (!session) return;

  if (req.method === 'GET') {
    return sendJson(res, 200, { ok: true, excelGraph: getGraphConfigStatus() });
  }

  if (req.method !== 'POST') {
    return sendError(res, 405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  try {
    const graphCfg = getGraphConfigStatus();
    if (!graphCfg.configured) {
      return sendError(
        res,
        503,
        `Integrasi Microsoft Excel Online (Microsoft Graph API) belum dikonfigurasi. Variabel yang dibutuhkan: ${graphCfg.missingVars.join(', ')}`,
        'GRAPH_NOT_CONFIGURED',
        { excelGraph: graphCfg }
      );
    }

    const supabase = getSupabaseAdmin();
    const [guruRes, absensiRes, izinRes, jadwalRes] = await Promise.all([
      supabase.from('guru').select('id,nama,pir,jenis_kelamin,jabatan,mapel,no_hp,email,username,status_aktif,jadwal_piket').order('nama', { ascending: true }),
      supabase.from('absensi_records').select('*').order('tanggal', { ascending: false }),
      supabase.from('izin_requests').select('*').order('created_at', { ascending: false }),
      supabase.from('jadwal_piket').select('*').order('sort_order', { ascending: true }),
    ]);

    if (guruRes.error) throw guruRes.error;
    if (absensiRes.error) throw absensiRes.error;
    if (izinRes.error) throw izinRes.error;
    if (jadwalRes.error) throw jadwalRes.error;

    const result = await syncWorkbookToOneDrive({
      guru: (guruRes.data || []).map(mapGuruRow),
      absensi: (absensiRes.data || []).map(mapAbsensiRow),
      izin: (izinRes.data || []).map(mapIzinRow),
      jadwal: (jadwalRes.data || []).map(mapJadwalRow),
    });

    await writeLog(
      supabase,
      session.nama,
      'SYNC_EXCEL_GRAPH',
      `Sinkronisasi ke Excel Online berhasil (${result.counts.absensi} absensi, ${result.counts.guru} guru)`
    );

    return sendJson(res, 200, result);
  } catch (err) {
    return sendError(
      res,
      err.statusCode || 500,
      err.message || 'Gagal menyinkronkan ke Microsoft Excel Online.',
      err.code || 'EXCEL_SYNC_ERROR'
    );
  }
};
