'use strict';

function mapGuruRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    nama: row.nama,
    pir: row.pir || '',
    jenis_kelamin: row.jenis_kelamin || '',
    jabatan: row.jabatan || '',
    mapel: row.mapel || '',
    no_hp: row.no_hp || '',
    email: row.email || '',
    username: row.username,
    status_aktif: row.status_aktif || 'aktif',
    jadwal_piket: Boolean(row.jadwal_piket),
    updatedAt: row.updated_at,
  };
}

function mapAbsensiRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    guruId: row.guru_id,
    guruNama: row.guru_nama,
    tanggal: row.tanggal,
    status: row.status,
    jamMasuk: row.jam_masuk || null,
    jamPulang: row.jam_pulang || null,
    foto: row.foto || null,
    koordinat: row.koordinat || null,
    keterangan: row.keterangan || '',
    updatedAt: row.updated_at,
  };
}

function mapIzinRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    guruId: row.guru_id,
    guruNama: row.guru_nama,
    jenis: row.jenis,
    tanggal: row.tanggal,
    keterangan: row.keterangan,
    status: row.status,
    reviewedBy: row.reviewed_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapJadwalRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    hari: row.hari,
    piket: {
      masuk: row.piket_masuk,
      pulang: row.piket_pulang,
    },
    nonPiket: {
      masuk: row.non_piket_masuk,
      pulang: row.non_piket_pulang,
    },
    aktif: Boolean(row.aktif),
    sortOrder: row.sort_order ?? 0,
    updatedAt: row.updated_at,
  };
}

function mapSettingsRow(row) {
  if (!row) return null;
  return {
    namaSekolah: row.nama_sekolah,
    lokasiLat: Number(row.lokasi_lat),
    lokasiLng: Number(row.lokasi_lng),
    radiusMeters: Number(row.radius_meters),
    jamMasukMulai: row.jam_masuk_mulai,
    jamMasukSelesai: row.jam_masuk_selesai,
    toleransiMenitTerlambat: Number(row.toleransi_menit_terlambat),
    jamPulang: row.jam_pulang,
    hariAktif: Array.isArray(row.hari_aktif) ? row.hari_aktif : ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat'],
    wajibFoto: Boolean(row.wajib_foto),
    wajibGPS: Boolean(row.wajib_gps),
    customLogo: row.custom_logo || null,
    updatedAt: row.updated_at,
  };
}

function mapLogRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    waktu: row.waktu,
    user: row.actor,
    aksi: row.aksi,
    keterangan: row.keterangan,
  };
}

module.exports = {
  mapGuruRow,
  mapAbsensiRow,
  mapIzinRow,
  mapJadwalRow,
  mapSettingsRow,
  mapLogRow,
};
