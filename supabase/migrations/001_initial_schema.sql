-- ============================================================================
-- ABSENSI GURU AN NAMIROH — SUPABASE / POSTGRESQL INITIAL SCHEMA & MIGRATION
-- File: supabase/migrations/001_initial_schema.sql
-- Aman dijalankan berulang (idempotent): tidak menghapus atau menimpa data lama.
-- ============================================================================

-- 1. Helper trigger untuk updated_at otomatis
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 2. Tabel Admin Accounts
CREATE TABLE IF NOT EXISTS public.admin_accounts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  nama TEXT NOT NULL DEFAULT 'Administrator',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_admin_accounts_updated_at ON public.admin_accounts;
CREATE TRIGGER trg_admin_accounts_updated_at
  BEFORE UPDATE ON public.admin_accounts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 3. Tabel Guru (menggunakan PIR, lengkap dengan biodata & jadwal piket)
CREATE TABLE IF NOT EXISTS public.guru (
  id TEXT PRIMARY KEY,
  nama TEXT NOT NULL,
  pir TEXT NOT NULL DEFAULT '',
  jenis_kelamin TEXT NOT NULL DEFAULT '',
  jabatan TEXT NOT NULL DEFAULT '',
  mapel TEXT NOT NULL DEFAULT '',
  no_hp TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  status_aktif TEXT NOT NULL DEFAULT 'aktif' CHECK (status_aktif IN ('aktif', 'nonaktif')),
  jadwal_piket BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guru_username ON public.guru(username);
CREATE INDEX IF NOT EXISTS idx_guru_status ON public.guru(status_aktif);

DROP TRIGGER IF EXISTS trg_guru_updated_at ON public.guru;
CREATE TRIGGER trg_guru_updated_at
  BEFORE UPDATE ON public.guru
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4. Tabel Absensi Records
CREATE TABLE IF NOT EXISTS public.absensi_records (
  id TEXT PRIMARY KEY,
  guru_id TEXT NOT NULL REFERENCES public.guru(id) ON DELETE CASCADE,
  guru_nama TEXT NOT NULL,
  tanggal DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'hadir' CHECK (status IN ('hadir', 'terlambat', 'izin', 'alpha')),
  jam_masuk TEXT,
  jam_pulang TEXT,
  foto TEXT,
  koordinat TEXT,
  keterangan TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (guru_id, tanggal)
);

CREATE INDEX IF NOT EXISTS idx_absensi_tanggal ON public.absensi_records(tanggal DESC);
CREATE INDEX IF NOT EXISTS idx_absensi_guru_tanggal ON public.absensi_records(guru_id, tanggal DESC);
CREATE INDEX IF NOT EXISTS idx_absensi_status ON public.absensi_records(status);

DROP TRIGGER IF EXISTS trg_absensi_records_updated_at ON public.absensi_records;
CREATE TRIGGER trg_absensi_records_updated_at
  BEFORE UPDATE ON public.absensi_records
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 5. Tabel Pengajuan Izin
CREATE TABLE IF NOT EXISTS public.izin_requests (
  id TEXT PRIMARY KEY,
  guru_id TEXT NOT NULL REFERENCES public.guru(id) ON DELETE CASCADE,
  guru_nama TEXT NOT NULL,
  jenis TEXT NOT NULL,
  tanggal DATE NOT NULL,
  keterangan TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu', 'disetujui', 'ditolak')),
  reviewed_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_izin_guru_id ON public.izin_requests(guru_id);
CREATE INDEX IF NOT EXISTS idx_izin_status ON public.izin_requests(status);
CREATE INDEX IF NOT EXISTS idx_izin_created_at ON public.izin_requests(created_at DESC);

DROP TRIGGER IF EXISTS trg_izin_requests_updated_at ON public.izin_requests;
CREATE TRIGGER trg_izin_requests_updated_at
  BEFORE UPDATE ON public.izin_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 6. Tabel Jadwal Piket
CREATE TABLE IF NOT EXISTS public.jadwal_piket (
  id TEXT PRIMARY KEY,
  hari TEXT NOT NULL,
  piket_masuk TEXT NOT NULL DEFAULT '06:30',
  piket_pulang TEXT NOT NULL DEFAULT '17:00',
  non_piket_masuk TEXT NOT NULL DEFAULT '06:45',
  non_piket_pulang TEXT NOT NULL DEFAULT '16:00',
  aktif BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_jadwal_piket_updated_at ON public.jadwal_piket;
CREATE TRIGGER trg_jadwal_piket_updated_at
  BEFORE UPDATE ON public.jadwal_piket
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 7. Tabel Pengaturan Aplikasi (Singleton Row id=1)
CREATE TABLE IF NOT EXISTS public.app_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  nama_sekolah TEXT NOT NULL DEFAULT 'SMP AN NAMIROH',
  lokasi_lat DOUBLE PRECISION NOT NULL DEFAULT 0.5100,
  lokasi_lng DOUBLE PRECISION NOT NULL DEFAULT 101.4479,
  radius_meters INTEGER NOT NULL DEFAULT 200,
  jam_masuk_mulai TEXT NOT NULL DEFAULT '06:30',
  jam_masuk_selesai TEXT NOT NULL DEFAULT '08:00',
  toleransi_menit_terlambat INTEGER NOT NULL DEFAULT 15,
  jam_pulang TEXT NOT NULL DEFAULT '15:30',
  hari_aktif JSONB NOT NULL DEFAULT '["Senin","Selasa","Rabu","Kamis","Jumat"]'::jsonb,
  wajib_foto BOOLEAN NOT NULL DEFAULT TRUE,
  wajib_gps BOOLEAN NOT NULL DEFAULT TRUE,
  custom_logo TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_app_settings_updated_at ON public.app_settings;
CREATE TRIGGER trg_app_settings_updated_at
  BEFORE UPDATE ON public.app_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 8. Tabel Log Aktivitas Admin
CREATE TABLE IF NOT EXISTS public.log_aktivitas (
  id TEXT PRIMARY KEY,
  waktu TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor TEXT NOT NULL,
  aksi TEXT NOT NULL,
  keterangan TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_log_aktivitas_waktu ON public.log_aktivitas(waktu DESC);

-- 9. Tabel Sinyal Sinkronisasi Realtime (tanpa data sensitif)
CREATE TABLE IF NOT EXISTS public.sync_signals (
  scope TEXT PRIMARY KEY,
  version BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- DATA KONFIGURASI AWAL YANG AMAN (TIDAK MENIMPA DATA YANG SUDAH ADA)
-- Catatan: Tidak mengisi data guru/absensi dummy ke database produksi.
-- ============================================================================
INSERT INTO public.app_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.jadwal_piket (id, hari, piket_masuk, piket_pulang, non_piket_masuk, non_piket_pulang, aktif, sort_order)
VALUES
  ('J1', 'Senin',  '06:30', '17:00', '06:45', '16:00', TRUE, 1),
  ('J2', 'Selasa', '06:30', '17:00', '06:45', '16:00', TRUE, 2),
  ('J3', 'Rabu',   '06:30', '17:00', '06:50', '16:00', TRUE, 3),
  ('J4', 'Kamis',  '06:30', '17:00', '06:50', '16:00', TRUE, 4),
  ('J5', 'Jumat',  '06:30', '16:40', '06:50', '16:00', TRUE, 5)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sync_signals (scope, version)
VALUES
  ('global', 1),
  ('guru', 1),
  ('absensi', 1),
  ('izin', 1),
  ('jadwal', 1),
  ('settings', 1)
ON CONFLICT (scope) DO NOTHING;

-- ============================================================================
-- ROW LEVEL SECURITY (RLS) & SUPABASE REALTIME
-- Backend API Vercel memakai SUPABASE_SERVICE_ROLE_KEY (bypass RLS di server).
-- Client anon hanya diizinkan membaca sync_signals agar Realtime aman.
-- ============================================================================
ALTER TABLE public.admin_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guru ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.absensi_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.izin_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jadwal_piket ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.log_aktivitas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_signals ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.admin_accounts, public.guru, public.absensi_records, public.izin_requests, public.jadwal_piket, public.app_settings, public.log_aktivitas, public.sync_signals TO service_role;
GRANT SELECT ON TABLE public.sync_signals TO anon, authenticated;

DROP POLICY IF EXISTS "service_role_all_admin_accounts" ON public.admin_accounts;
CREATE POLICY "service_role_all_admin_accounts" ON public.admin_accounts FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_guru" ON public.guru;
CREATE POLICY "service_role_all_guru" ON public.guru FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_absensi_records" ON public.absensi_records;
CREATE POLICY "service_role_all_absensi_records" ON public.absensi_records FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_izin_requests" ON public.izin_requests;
CREATE POLICY "service_role_all_izin_requests" ON public.izin_requests FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_jadwal_piket" ON public.jadwal_piket;
CREATE POLICY "service_role_all_jadwal_piket" ON public.jadwal_piket FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_app_settings" ON public.app_settings;
CREATE POLICY "service_role_all_app_settings" ON public.app_settings FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "authenticated_read_app_settings" ON public.app_settings;
CREATE POLICY "authenticated_read_app_settings" ON public.app_settings FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "service_role_all_log_aktivitas" ON public.log_aktivitas;
CREATE POLICY "service_role_all_log_aktivitas" ON public.log_aktivitas FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow anon read sync_signals" ON public.sync_signals;
CREATE POLICY "Allow anon read sync_signals"
  ON public.sync_signals
  FOR SELECT
  TO anon, authenticated
  USING (true);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'sync_signals'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.sync_signals;
    END IF;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
