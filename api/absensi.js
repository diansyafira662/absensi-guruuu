'use strict';

const { sendJson, sendError, readBody } = require('./_lib/http');
const { getSupabaseAdmin, bumpSyncSignal, writeLog } = require('./_lib/supabase');
const { requireAuth } = require('./_lib/auth');
const { mapAbsensiRow } = require('./_lib/mappers');

module.exports = async (req, res) => {
  const session = requireAuth(req, res);
  if (!session) return;

  try {
    const supabase = getSupabaseAdmin();

    // Guru atau admin submit absensi masuk / pulang
    if (req.method === 'POST') {
      const body = await readBody(req);
      const guruId = session.role === 'admin' && body.guruId ? String(body.guruId) : session.id;
      const mode = body.mode === 'pulang' ? 'pulang' : 'masuk';
      const tanggal = String(body.tanggal || '').slice(0, 10);
      const waktu = String(body.waktu || '').slice(0, 5);

      if (!tanggal || !waktu) {
        return sendError(res, 400, 'Tanggal dan waktu absensi wajib diisi.', 'BAD_REQUEST');
      }

      const { data: guruRow, error: guruErr } = await supabase
        .from('guru')
        .select('id, nama, status_aktif')
        .eq('id', guruId)
        .maybeSingle();

      if (guruErr) throw guruErr;
      if (!guruRow || guruRow.status_aktif === 'nonaktif') {
        return sendError(res, 403, 'Akun guru tidak aktif atau tidak ditemukan.', 'FORBIDDEN');
      }

      const recordId = `${guruId}_${tanggal}`;
      const { data: existing, error: exErr } = await supabase
        .from('absensi_records')
        .select('*')
        .eq('id', recordId)
        .maybeSingle();

      if (exErr) throw exErr;

      let payload;
      if (mode === 'masuk') {
        payload = {
          id: recordId,
          guru_id: guruId,
          guru_nama: guruRow.nama,
          tanggal,
          status: ['hadir', 'terlambat', 'izin', 'alpha'].includes(body.status) ? body.status : 'hadir',
          jam_masuk: existing?.jam_masuk || waktu,
          jam_pulang: existing?.jam_pulang || null,
          foto: body.foto || existing?.foto || null,
          koordinat: body.koordinat || existing?.koordinat || null,
          keterangan: existing?.keterangan || '',
        };
      } else {
        if (!existing || !existing.jam_masuk) {
          return sendError(res, 400, 'Anda harus melakukan absen masuk terlebih dahulu sebelum absen pulang.', 'BAD_REQUEST');
        }
        payload = {
          id: recordId,
          guru_id: guruId,
          guru_nama: guruRow.nama,
          tanggal,
          status: existing.status,
          jam_masuk: existing.jam_masuk,
          jam_pulang: waktu,
          foto: existing.foto || body.foto || null,
          koordinat: existing.koordinat || body.koordinat || null,
          keterangan: existing.keterangan || '',
        };
      }

      const { data: saved, error: saveErr } = await supabase
        .from('absensi_records')
        .upsert(payload, { onConflict: 'id' })
        .select('*')
        .single();

      if (saveErr) throw saveErr;
      await bumpSyncSignal(supabase, 'absensi');

      return sendJson(res, 200, { ok: true, record: mapAbsensiRow(saved) });
    }

    // Admin edit absensi
    if (req.method === 'PUT') {
      if (session.role !== 'admin') {
        return sendError(res, 403, 'Hanya admin yang dapat mengubah rekap absensi.', 'FORBIDDEN');
      }
      const body = await readBody(req);
      const id = String(body.id || '').trim();
      if (!id) return sendError(res, 400, 'ID absensi wajib diisi.', 'BAD_REQUEST');

      const updateFields = {
        jam_masuk: body.jamMasuk ? String(body.jamMasuk) : null,
        jam_pulang: body.jamPulang ? String(body.jamPulang) : null,
        status: ['hadir', 'terlambat', 'izin', 'alpha'].includes(body.status) ? body.status : 'hadir',
        keterangan: String(body.keterangan || '').trim(),
      };

      const { data: updated, error } = await supabase
        .from('absensi_records')
        .update(updateFields)
        .eq('id', id)
        .select('*')
        .single();

      if (error) throw error;

      await Promise.all([
        writeLog(
          supabase,
          session.nama,
          'EDIT_ABSENSI',
          `Edit absensi ${updated.guru_nama} (${updated.tanggal}) -> ${updated.status}`
        ),
        bumpSyncSignal(supabase, 'absensi'),
      ]);

      return sendJson(res, 200, { ok: true, record: mapAbsensiRow(updated) });
    }

    // Admin hapus absensi
    if (req.method === 'DELETE') {
      if (session.role !== 'admin') {
        return sendError(res, 403, 'Hanya admin yang dapat menghapus data absensi.', 'FORBIDDEN');
      }
      const url = new URL(req.url, 'http://localhost');
      const body = req.headers['content-length'] ? await readBody(req).catch(() => ({})) : {};
      const id = String(url.searchParams.get('id') || body.id || '').trim();
      if (!id) return sendError(res, 400, 'ID absensi wajib diisi.', 'BAD_REQUEST');

      const { data: target } = await supabase
        .from('absensi_records')
        .select('guru_nama, tanggal')
        .eq('id', id)
        .maybeSingle();

      const { error } = await supabase.from('absensi_records').delete().eq('id', id);
      if (error) throw error;

      await Promise.all([
        writeLog(
          supabase,
          session.nama,
          'HAPUS_ABSENSI',
          `Hapus absensi ${target?.guru_nama || id} (${target?.tanggal || '-'})`
        ),
        bumpSyncSignal(supabase, 'absensi'),
      ]);

      return sendJson(res, 200, { ok: true });
    }

    return sendError(res, 405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  } catch (err) {
    return sendError(
      res,
      err.statusCode || 500,
      err.message || 'Gagal menyimpan data absensi.',
      err.code || 'ABSENSI_ERROR'
    );
  }
};
