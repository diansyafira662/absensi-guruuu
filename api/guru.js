'use strict';

const { sendJson, sendError, readBody } = require('./_lib/http');
const { getSupabaseAdmin, bumpSyncSignal, writeLog } = require('./_lib/supabase');
const { hashPassword, requireAuth } = require('./_lib/auth');
const { mapGuruRow } = require('./_lib/mappers');

module.exports = async (req, res) => {
  const session = requireAuth(req, res, ['admin']);
  if (!session) return;

  try {
    const supabase = getSupabaseAdmin();

    if (req.method === 'POST') {
      const body = await readBody(req);
      const nama = String(body.nama || '').trim();
      const username = String(body.username || '').trim();
      if (!nama || !username) {
        return sendError(res, 400, 'Nama dan username wajib diisi.', 'BAD_REQUEST');
      }

      const password = String(body.password || 'guru123');
      const id = String(body.id || `G${String(Date.now()).slice(-6)}`);

      const { data: existingUser } = await supabase
        .from('guru')
        .select('id')
        .eq('username', username)
        .maybeSingle();

      if (existingUser) {
        return sendError(res, 409, `Username "${username}" sudah digunakan guru lain.`, 'DUPLICATE_USERNAME');
      }

      const row = {
        id,
        nama,
        pir: String(body.pir || '').trim(),
        jenis_kelamin: String(body.jenis_kelamin || '').trim(),
        jabatan: String(body.jabatan || '').trim(),
        mapel: String(body.mapel || '').trim(),
        no_hp: String(body.no_hp || '').trim(),
        email: String(body.email || '').trim(),
        username,
        password_hash: hashPassword(password),
        status_aktif: body.status_aktif === 'nonaktif' ? 'nonaktif' : 'aktif',
        jadwal_piket: Boolean(body.jadwal_piket),
      };

      const { data, error } = await supabase
        .from('guru')
        .insert(row)
        .select('id,nama,pir,jenis_kelamin,jabatan,mapel,no_hp,email,username,status_aktif,jadwal_piket,updated_at')
        .single();

      if (error) throw error;

      await Promise.all([
        writeLog(supabase, session.nama, 'TAMBAH_GURU', `Tambah guru baru: ${nama}`),
        bumpSyncSignal(supabase, 'guru'),
      ]);

      return sendJson(res, 201, { ok: true, guru: mapGuruRow(data) });
    }

    if (req.method === 'PUT') {
      const body = await readBody(req);
      const id = String(body.id || '').trim();
      if (!id) return sendError(res, 400, 'ID guru wajib disertakan.', 'BAD_REQUEST');

      const nama = String(body.nama || '').trim();
      const username = String(body.username || '').trim();
      if (!nama || !username) {
        return sendError(res, 400, 'Nama dan username wajib diisi.', 'BAD_REQUEST');
      }

      const { data: conflictUser } = await supabase
        .from('guru')
        .select('id')
        .eq('username', username)
        .neq('id', id)
        .maybeSingle();

      if (conflictUser) {
        return sendError(res, 409, `Username "${username}" sudah dipakai guru lain.`, 'DUPLICATE_USERNAME');
      }

      const updateFields = {
        nama,
        pir: String(body.pir || '').trim(),
        jenis_kelamin: String(body.jenis_kelamin || '').trim(),
        jabatan: String(body.jabatan || '').trim(),
        mapel: String(body.mapel || '').trim(),
        no_hp: String(body.no_hp || '').trim(),
        email: String(body.email || '').trim(),
        username,
        status_aktif: body.status_aktif === 'nonaktif' ? 'nonaktif' : 'aktif',
        jadwal_piket: Boolean(body.jadwal_piket),
      };

      if (body.password && String(body.password).length > 0) {
        updateFields.password_hash = hashPassword(String(body.password));
      }

      const { data, error } = await supabase
        .from('guru')
        .update(updateFields)
        .eq('id', id)
        .select('id,nama,pir,jenis_kelamin,jabatan,mapel,no_hp,email,username,status_aktif,jadwal_piket,updated_at')
        .single();

      if (error) throw error;

      // Sinkronkan nama guru pada catatan absensi & izin agar konsisten di semua perangkat
      await Promise.all([
        supabase.from('absensi_records').update({ guru_nama: nama }).eq('guru_id', id),
        supabase.from('izin_requests').update({ guru_nama: nama }).eq('guru_id', id),
        writeLog(supabase, session.nama, 'EDIT_GURU', `Edit data guru: ${nama}`),
        bumpSyncSignal(supabase, 'guru'),
        bumpSyncSignal(supabase, 'absensi'),
      ]);

      return sendJson(res, 200, { ok: true, guru: mapGuruRow(data) });
    }

    if (req.method === 'DELETE') {
      const url = new URL(req.url, 'http://localhost');
      const body = req.headers['content-length'] ? await readBody(req).catch(() => ({})) : {};
      const id = String(url.searchParams.get('id') || body.id || '').trim();
      if (!id) return sendError(res, 400, 'ID guru wajib disertakan.', 'BAD_REQUEST');

      const { data: target } = await supabase.from('guru').select('nama').eq('id', id).maybeSingle();
      const { error } = await supabase.from('guru').delete().eq('id', id);
      if (error) throw error;

      await Promise.all([
        writeLog(supabase, session.nama, 'HAPUS_GURU', `Hapus guru: ${target?.nama || id}`),
        bumpSyncSignal(supabase, 'guru'),
        bumpSyncSignal(supabase, 'absensi'),
      ]);

      return sendJson(res, 200, { ok: true });
    }

    return sendError(res, 405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  } catch (err) {
    return sendError(
      res,
      err.statusCode || 500,
      err.message || 'Gagal memproses data guru.',
      err.code || 'GURU_ERROR'
    );
  }
};
