'use strict';

const { sendJson, sendError, readBody } = require('./_lib/http');
const { getSupabaseAdmin, bumpSyncSignal, writeLog } = require('./_lib/supabase');
const { requireAuth } = require('./_lib/auth');
const { mapSettingsRow } = require('./_lib/mappers');

module.exports = async (req, res) => {
  const session = requireAuth(req, res, ['admin']);
  if (!session) return;

  try {
    const supabase = getSupabaseAdmin();

    if (req.method === 'PUT') {
      const body = await readBody(req);

      if (body.action === 'logo') {
        const customLogo = body.customLogo || null;
        const { data, error } = await supabase
          .from('app_settings')
          .upsert({ id: 1, custom_logo: customLogo }, { onConflict: 'id' })
          .select('*')
          .single();
        if (error) throw error;

        await Promise.all([
          writeLog(
            supabase,
            session.nama,
            customLogo ? 'UBAH_LOGO' : 'RESET_LOGO',
            customLogo ? 'Logo sekolah diperbarui' : 'Logo dikembalikan ke default An Namiroh'
          ),
          bumpSyncSignal(supabase, 'settings'),
        ]);

        return sendJson(res, 200, { ok: true, settings: mapSettingsRow(data) });
      }

      const updateFields = {
        nama_sekolah: String(body.namaSekolah || 'SMP AN NAMIROH').trim(),
        lokasi_lat: Number(body.lokasiLat) || 0,
        lokasi_lng: Number(body.lokasiLng) || 0,
        radius_meters: parseInt(body.radiusMeters, 10) || 200,
        jam_masuk_mulai: String(body.jamMasukMulai || '06:30'),
        jam_masuk_selesai: String(body.jamMasukSelesai || '08:00'),
        toleransi_menit_terlambat: parseInt(body.toleransiMenitTerlambat, 10) || 15,
        jam_pulang: String(body.jamPulang || '15:30'),
        wajib_foto: Boolean(body.wajibFoto),
        wajib_gps: Boolean(body.wajibGPS),
      };

      const { data, error } = await supabase
        .from('app_settings')
        .upsert({ id: 1, ...updateFields }, { onConflict: 'id' })
        .select('*')
        .single();

      if (error) throw error;

      await Promise.all([
        writeLog(supabase, session.nama, 'UPDATE_PENGATURAN', 'Pengaturan sistem absensi diperbarui'),
        bumpSyncSignal(supabase, 'settings'),
      ]);

      return sendJson(res, 200, { ok: true, settings: mapSettingsRow(data) });
    }

    if (req.method === 'DELETE') {
      const url = new URL(req.url, 'http://localhost');
      if (url.searchParams.get('target') === 'log') {
        const { error } = await supabase.from('log_aktivitas').delete().neq('id', '');
        if (error) throw error;
        await bumpSyncSignal(supabase, 'global');
        return sendJson(res, 200, { ok: true });
      }
      return sendError(res, 400, 'Target hapus tidak valid.', 'BAD_REQUEST');
    }

    return sendError(res, 405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  } catch (err) {
    return sendError(
      res,
      err.statusCode || 500,
      err.message || 'Gagal menyimpan pengaturan.',
      err.code || 'SETTINGS_ERROR'
    );
  }
};
