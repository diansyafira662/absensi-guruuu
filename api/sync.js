'use strict';

const { sendJson, sendError } = require('./_lib/http');
const { getSupabaseAdmin } = require('./_lib/supabase');
const { requireAuth } = require('./_lib/auth');
const { getGraphConfigStatus } = require('./_lib/graph');
const {
  mapGuruRow,
  mapAbsensiRow,
  mapIzinRow,
  mapJadwalRow,
  mapSettingsRow,
  mapLogRow,
} = require('./_lib/mappers');

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    return sendError(res, 405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const session = requireAuth(req, res);
  if (!session) return;

  try {
    const supabase = getSupabaseAdmin();

    const [jadwalRes, settingsRes, signalsRes] = await Promise.all([
      supabase.from('jadwal_piket').select('*').order('sort_order', { ascending: true }).order('id', { ascending: true }),
      supabase.from('app_settings').select('*').eq('id', 1).maybeSingle(),
      supabase.from('sync_signals').select('*'),
    ]);

    if (jadwalRes.error) throw jadwalRes.error;
    if (settingsRes.error) throw settingsRes.error;
    if (signalsRes.error) throw signalsRes.error;

    let settingsRow = settingsRes.data;
    if (!settingsRow) {
      const { data: ensured } = await supabase
        .from('app_settings')
        .upsert({ id: 1 }, { onConflict: 'id', ignoreDuplicates: true })
        .select('*')
        .maybeSingle();
      settingsRow = ensured || null;
    }

    if (session.role === 'admin') {
      const [guruRes, absensiRes, izinRes, logRes] = await Promise.all([
        supabase.from('guru').select('id,nama,pir,jenis_kelamin,jabatan,mapel,no_hp,email,username,status_aktif,jadwal_piket,updated_at').order('nama', { ascending: true }),
        supabase.from('absensi_records').select('*').order('tanggal', { ascending: false }).limit(1500),
        supabase.from('izin_requests').select('*').order('created_at', { ascending: false }).limit(500),
        supabase.from('log_aktivitas').select('*').order('waktu', { ascending: false }).limit(200),
      ]);

      if (guruRes.error) throw guruRes.error;
      if (absensiRes.error) throw absensiRes.error;
      if (izinRes.error) throw izinRes.error;
      if (logRes.error) throw logRes.error;

      return sendJson(res, 200, {
        ok: true,
        role: 'admin',
        syncedAt: new Date().toISOString(),
        signals: signalsRes.data || [],
        excelGraph: getGraphConfigStatus(),
        data: {
          guruList: (guruRes.data || []).map(mapGuruRow),
          absensiRecords: (absensiRes.data || []).map(mapAbsensiRow),
          izinRequests: (izinRes.data || []).map(mapIzinRow),
          jadwalPiket: (jadwalRes.data || []).map(mapJadwalRow),
          settings: mapSettingsRow(settingsRow),
          logAktivitas: (logRes.data || []).map(mapLogRow),
        },
      });
    }

    // Role guru: hanya menerima profil, absensi, dan izin miliknya sendiri + jadwal & pengaturan umum
    const [myGuruRes, myAbsensiRes, myIzinRes] = await Promise.all([
      supabase.from('guru').select('id,nama,pir,jenis_kelamin,jabatan,mapel,no_hp,email,username,status_aktif,jadwal_piket,updated_at').eq('id', session.id).maybeSingle(),
      supabase.from('absensi_records').select('*').eq('guru_id', session.id).order('tanggal', { ascending: false }).limit(500),
      supabase.from('izin_requests').select('*').eq('guru_id', session.id).order('created_at', { ascending: false }).limit(200),
    ]);

    if (myGuruRes.error) throw myGuruRes.error;
    if (myAbsensiRes.error) throw myAbsensiRes.error;
    if (myIzinRes.error) throw myIzinRes.error;

    if (!myGuruRes.data || myGuruRes.data.status_aktif === 'nonaktif') {
      return sendError(res, 403, 'Akun guru tidak ditemukan atau berstatus non-aktif.', 'ACCOUNT_INACTIVE');
    }

    return sendJson(res, 200, {
      ok: true,
      role: 'guru',
      syncedAt: new Date().toISOString(),
      signals: signalsRes.data || [],
      data: {
        currentUser: { ...mapGuruRow(myGuruRes.data), role: 'guru' },
        absensiRecords: (myAbsensiRes.data || []).map(mapAbsensiRow),
        izinRequests: (myIzinRes.data || []).map(mapIzinRow),
        jadwalPiket: (jadwalRes.data || []).map(mapJadwalRow),
        settings: mapSettingsRow(settingsRow),
      },
    });
  } catch (err) {
    return sendError(
      res,
      err.statusCode || 500,
      err.message || 'Gagal menyinkronkan data dari database pusat.',
      err.code || 'SYNC_ERROR'
    );
  }
};
