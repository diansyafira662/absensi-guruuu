'use strict';

const { sendJson, sendError, readBody } = require('./_lib/http');
const { getSupabaseAdmin, bumpSyncSignal, writeLog } = require('./_lib/supabase');
const { requireAuth } = require('./_lib/auth');
const { mapJadwalRow } = require('./_lib/mappers');

const DAY_ORDER = { Senin: 1, Selasa: 2, Rabu: 3, Kamis: 4, Jumat: 5, Sabtu: 6, Minggu: 7 };

module.exports = async (req, res) => {
  const session = requireAuth(req, res, ['admin']);
  if (!session) return;

  try {
    const supabase = getSupabaseAdmin();

    if (req.method === 'POST' || req.method === 'PUT') {
      const body = await readBody(req);

      if (body.action === 'toggle') {
        const id = String(body.id || '').trim();
        if (!id) return sendError(res, 400, 'ID jadwal wajib diisi.', 'BAD_REQUEST');
        const { data: current, error: curErr } = await supabase
          .from('jadwal_piket')
          .select('*')
          .eq('id', id)
          .single();
        if (curErr) throw curErr;

        const nextAktif = !current.aktif;
        const { data: updated, error: updErr } = await supabase
          .from('jadwal_piket')
          .update({ aktif: nextAktif })
          .eq('id', id)
          .select('*')
          .single();
        if (updErr) throw updErr;

        await Promise.all([
          writeLog(supabase, session.nama, 'TOGGLE_JADWAL', `Jadwal ${updated.hari} -> ${nextAktif ? 'Aktif' : 'Nonaktif'}`),
          bumpSyncSignal(supabase, 'jadwal'),
        ]);
        return sendJson(res, 200, { ok: true, jadwal: mapJadwalRow(updated) });
      }

      const hari = String(body.hari || '').trim();
      if (!hari) return sendError(res, 400, 'Hari wajib diisi.', 'BAD_REQUEST');

      const id = String(body.id || `J${String(Date.now()).slice(-5)}`);
      const row = {
        id,
        hari,
        piket_masuk: body.piket?.masuk || '06:30',
        piket_pulang: body.piket?.pulang || '17:00',
        non_piket_masuk: body.nonPiket?.masuk || '06:45',
        non_piket_pulang: body.nonPiket?.pulang || '16:00',
        aktif: body.aktif !== undefined ? Boolean(body.aktif) : true,
        sort_order: DAY_ORDER[hari] || 9,
      };

      const { data: saved, error } = await supabase
        .from('jadwal_piket')
        .upsert(row, { onConflict: 'id' })
        .select('*')
        .single();
      if (error) throw error;

      await Promise.all([
        writeLog(
          supabase,
          session.nama,
          body.id ? 'EDIT_JADWAL' : 'TAMBAH_JADWAL',
          `${body.id ? 'Edit' : 'Tambah'} jadwal hari ${hari}`
        ),
        bumpSyncSignal(supabase, 'jadwal'),
      ]);

      return sendJson(res, 200, { ok: true, jadwal: mapJadwalRow(saved) });
    }

    if (req.method === 'DELETE') {
      const url = new URL(req.url, 'http://localhost');
      const body = req.headers['content-length'] ? await readBody(req).catch(() => ({})) : {};
      const id = String(url.searchParams.get('id') || body.id || '').trim();
      if (!id) return sendError(res, 400, 'ID jadwal wajib diisi.', 'BAD_REQUEST');

      const { data: target } = await supabase.from('jadwal_piket').select('hari').eq('id', id).maybeSingle();
      const { error } = await supabase.from('jadwal_piket').delete().eq('id', id);
      if (error) throw error;

      await Promise.all([
        writeLog(supabase, session.nama, 'HAPUS_JADWAL', `Hapus jadwal hari ${target?.hari || id}`),
        bumpSyncSignal(supabase, 'jadwal'),
      ]);

      return sendJson(res, 200, { ok: true });
    }

    return sendError(res, 405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  } catch (err) {
    return sendError(
      res,
      err.statusCode || 500,
      err.message || 'Gagal menyimpan jadwal piket.',
      err.code || 'JADWAL_ERROR'
    );
  }
};
