'use strict';

const { sendJson, sendError, readBody } = require('./_lib/http');
const { getSupabaseAdmin, bumpSyncSignal, writeLog } = require('./_lib/supabase');
const { requireAuth } = require('./_lib/auth');
const { mapIzinRow } = require('./_lib/mappers');

module.exports = async (req, res) => {
  const session = requireAuth(req, res);
  if (!session) return;

  try {
    const supabase = getSupabaseAdmin();

    if (req.method === 'POST') {
      const body = await readBody(req);
      const jenis = String(body.jenis || '').trim();
      const tanggal = String(body.tanggal || '').slice(0, 10);
      const keterangan = String(body.keterangan || '').trim();

      if (!jenis || !tanggal || !keterangan) {
        return sendError(res, 400, 'Jenis izin, tanggal, dan keterangan wajib diisi.', 'BAD_REQUEST');
      }

      const guruId = session.role === 'admin' && body.guruId ? String(body.guruId) : session.id;
      const { data: guruRow } = await supabase
        .from('guru')
        .select('id, nama')
        .eq('id', guruId)
        .maybeSingle();

      if (!guruRow) {
        return sendError(res, 404, 'Data guru tidak ditemukan.', 'NOT_FOUND');
      }

      const row = {
        id: String(body.id || Date.now()),
        guru_id: guruRow.id,
        guru_nama: guruRow.nama,
        jenis,
        tanggal,
        keterangan,
        status: 'menunggu',
      };

      const { data: inserted, error } = await supabase
        .from('izin_requests')
        .insert(row)
        .select('*')
        .single();

      if (error) throw error;
      await bumpSyncSignal(supabase, 'izin');

      return sendJson(res, 201, { ok: true, izin: mapIzinRow(inserted) });
    }

    if (req.method === 'PATCH') {
      if (session.role !== 'admin') {
        return sendError(res, 403, 'Hanya admin yang dapat menyetujui atau menolak izin.', 'FORBIDDEN');
      }

      const body = await readBody(req);
      const id = String(body.id || '').trim();
      const approved = Boolean(body.approved);
      if (!id) return sendError(res, 400, 'ID pengajuan izin wajib diisi.', 'BAD_REQUEST');

      const newStatus = approved ? 'disetujui' : 'ditolak';
      const { data: updated, error } = await supabase
        .from('izin_requests')
        .update({ status: newStatus, reviewed_by: session.nama })
        .eq('id', id)
        .select('*')
        .single();

      if (error) throw error;

      if (approved) {
        const absId = `${updated.guru_id}_${updated.tanggal}`;
        const { data: existingAbs } = await supabase
          .from('absensi_records')
          .select('id')
          .eq('id', absId)
          .maybeSingle();

        if (!existingAbs) {
          await supabase.from('absensi_records').insert({
            id: absId,
            guru_id: updated.guru_id,
            guru_nama: updated.guru_nama,
            tanggal: updated.tanggal,
            status: 'izin',
            jam_masuk: null,
            jam_pulang: null,
            foto: null,
            koordinat: null,
            keterangan: `${updated.jenis}: ${updated.keterangan}`,
          });
        }
      }

      await Promise.all([
        writeLog(
          supabase,
          session.nama,
          approved ? 'IZIN_DISETUJUI' : 'IZIN_DITOLAK',
          `${approved ? 'Setujui' : 'Tolak'} izin ${updated.guru_nama} (${updated.tanggal})`
        ),
        bumpSyncSignal(supabase, 'izin'),
        bumpSyncSignal(supabase, 'absensi'),
      ]);

      return sendJson(res, 200, { ok: true, izin: mapIzinRow(updated) });
    }

    return sendError(res, 405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  } catch (err) {
    return sendError(
      res,
      err.statusCode || 500,
      err.message || 'Gagal memproses pengajuan izin.',
      err.code || 'IZIN_ERROR'
    );
  }
};
