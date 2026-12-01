'use strict';

const { sendJson, sendError, readBody } = require('./_lib/http');
const { getSupabaseAdmin, bumpSyncSignal, writeLog } = require('./_lib/supabase');
const { hashPassword, requireAuth } = require('./_lib/auth');

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return sendError(res, 405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }

  const session = requireAuth(req, res, ['admin']);
  if (!session) return;

  try {
    const supabase = getSupabaseAdmin();
    const body = await readBody(req);

    const guruList = Array.isArray(body.guruList) ? body.guruList : [];
    const absensiRecords = Array.isArray(body.absensiRecords) ? body.absensiRecords : [];
    const izinRequests = Array.isArray(body.izinRequests) ? body.izinRequests : [];
    const jadwalPiket = Array.isArray(body.jadwalPiket) ? body.jadwalPiket : [];

    const summary = {
      guruInserted: 0,
      guruSkipped: 0,
      absensiInserted: 0,
      absensiSkipped: 0,
      izinInserted: 0,
      izinSkipped: 0,
      jadwalInserted: 0,
      jadwalSkipped: 0,
    };

    // 1. Migrasi guru (non-destruktif: jangan menimpa guru yang sudah ada, dukung nip -> pir)
    const { data: existingGuru, error: gErr } = await supabase
      .from('guru')
      .select('id, username');
    if (gErr) throw gErr;

    const existingGuruIds = new Set((existingGuru || []).map((g) => g.id));
    const existingUsernames = new Set((existingGuru || []).map((g) => g.username));

    const guruToInsert = [];
    for (const g of guruList) {
      if (!g || !g.id || !g.nama || !g.username) {
        summary.guruSkipped++;
        continue;
      }
      if (existingGuruIds.has(g.id) || existingUsernames.has(g.username)) {
        summary.guruSkipped++;
        continue;
      }
      existingGuruIds.add(g.id);
      existingUsernames.add(g.username);
      guruToInsert.push({
        id: String(g.id),
        nama: String(g.nama).trim(),
        pir: String(g.pir || g.nip || '').trim(),
        jenis_kelamin: String(g.jenis_kelamin || '').trim(),
        jabatan: String(g.jabatan || '').trim(),
        mapel: String(g.mapel || '').trim(),
        no_hp: String(g.no_hp || '').trim(),
        email: String(g.email || '').trim(),
        username: String(g.username).trim(),
        password_hash: g.password && String(g.password).startsWith('scrypt$')
          ? g.password
          : hashPassword(String(g.password || 'guru123')),
        status_aktif: g.status_aktif === 'nonaktif' ? 'nonaktif' : 'aktif',
        jadwal_piket: Boolean(g.jadwal_piket),
      });
    }

    if (guruToInsert.length > 0) {
      const { error } = await supabase
        .from('guru')
        .upsert(guruToInsert, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;
      summary.guruInserted = guruToInsert.length;
    }

    // 2. Migrasi absensi (non-destruktif)
    const { data: existingAbs, error: aErr } = await supabase
      .from('absensi_records')
      .select('id');
    if (aErr) throw aErr;
    const existingAbsIds = new Set((existingAbs || []).map((a) => a.id));

    const absToInsert = [];
    for (const r of absensiRecords) {
      if (!r || !r.id || !r.guruId || !r.tanggal || !existingGuruIds.has(r.guruId)) {
        summary.absensiSkipped++;
        continue;
      }
      if (existingAbsIds.has(r.id)) {
        summary.absensiSkipped++;
        continue;
      }
      existingAbsIds.add(r.id);
      absToInsert.push({
        id: String(r.id),
        guru_id: String(r.guruId),
        guru_nama: String(r.guruNama || 'Guru'),
        tanggal: String(r.tanggal).slice(0, 10),
        status: ['hadir', 'terlambat', 'izin', 'alpha'].includes(r.status) ? r.status : 'hadir',
        jam_masuk: r.jamMasuk || null,
        jam_pulang: r.jamPulang || null,
        foto: r.foto || null,
        koordinat: r.koordinat || null,
        keterangan: String(r.keterangan || ''),
      });
    }

    // Batch per 100 baris agar aman untuk ukuran payload
    for (let i = 0; i < absToInsert.length; i += 100) {
      const chunk = absToInsert.slice(i, i + 100);
      const { error } = await supabase
        .from('absensi_records')
        .upsert(chunk, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;
    }
    summary.absensiInserted = absToInsert.length;

    // 3. Migrasi izin (non-destruktif)
    const { data: existingIzin, error: iErr } = await supabase
      .from('izin_requests')
      .select('id');
    if (iErr) throw iErr;
    const existingIzinIds = new Set((existingIzin || []).map((x) => x.id));

    const izinToInsert = [];
    for (const r of izinRequests) {
      if (!r || !r.id || !r.guruId || !r.tanggal || !existingGuruIds.has(r.guruId)) {
        summary.izinSkipped++;
        continue;
      }
      if (existingIzinIds.has(r.id)) {
        summary.izinSkipped++;
        continue;
      }
      existingIzinIds.add(r.id);
      izinToInsert.push({
        id: String(r.id),
        guru_id: String(r.guruId),
        guru_nama: String(r.guruNama || 'Guru'),
        jenis: String(r.jenis || 'Izin'),
        tanggal: String(r.tanggal).slice(0, 10),
        keterangan: String(r.keterangan || ''),
        status: ['menunggu', 'disetujui', 'ditolak'].includes(r.status) ? r.status : 'menunggu',
      });
    }

    if (izinToInsert.length > 0) {
      const { error } = await supabase
        .from('izin_requests')
        .upsert(izinToInsert, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;
      summary.izinInserted = izinToInsert.length;
    }

    // 4. Migrasi jadwal piket (hanya menambah id yang belum ada)
    const { data: existingJadwal } = await supabase.from('jadwal_piket').select('id');
    const existingJadwalIds = new Set((existingJadwal || []).map((j) => j.id));
    const jadwalToInsert = [];
    for (const j of jadwalPiket) {
      if (!j || !j.id || !j.hari || existingJadwalIds.has(j.id)) {
        summary.jadwalSkipped++;
        continue;
      }
      existingJadwalIds.add(j.id);
      jadwalToInsert.push({
        id: String(j.id),
        hari: String(j.hari),
        piket_masuk: j.piket?.masuk || '06:30',
        piket_pulang: j.piket?.pulang || '17:00',
        non_piket_masuk: j.nonPiket?.masuk || '06:45',
        non_piket_pulang: j.nonPiket?.pulang || '16:00',
        aktif: j.aktif !== undefined ? Boolean(j.aktif) : true,
      });
    }
    if (jadwalToInsert.length > 0) {
      const { error } = await supabase
        .from('jadwal_piket')
        .upsert(jadwalToInsert, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;
      summary.jadwalInserted = jadwalToInsert.length;
    }

    await Promise.all([
      writeLog(
        supabase,
        session.nama,
        'MIGRASI_DATA',
        `Migrasi selesai: +${summary.guruInserted} guru, +${summary.absensiInserted} absensi, +${summary.izinInserted} izin, +${summary.jadwalInserted} jadwal`
      ),
      bumpSyncSignal(supabase, 'global'),
    ]);

    return sendJson(res, 200, { ok: true, summary });
  } catch (err) {
    return sendError(
      res,
      err.statusCode || 500,
      err.message || 'Gagal menjalankan migrasi data.',
      err.code || 'MIGRATE_ERROR'
    );
  }
};
