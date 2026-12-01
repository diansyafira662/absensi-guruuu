-- ============================================================================
-- PERBAIKAN & VERIFIKASI TABEL public.app_settings + SCHEMA CACHE POSTGREST
-- File: supabase/migrations/002_fix_app_settings_and_schema_cache.sql
-- Aman dijalankan berulang kali: TIDAK menghapus atau menimpa data lama.
-- ============================================================================

-- 1. Pastikan schema public dapat diakses oleh role Supabase API
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- 2. Buat fungsi trigger updated_at jika belum ada
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 3. Pastikan tabel public.app_settings tersedia dengan seluruh kolom yang dibutuhkan aplikasi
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

-- Jika tabel sudah pernah dibuat sebelumnya dengan kolom kurang lengkap, tambahkan kolom yang kurang
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS nama_sekolah TEXT NOT NULL DEFAULT 'SMP AN NAMIROH';
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS lokasi_lat DOUBLE PRECISION NOT NULL DEFAULT 0.5100;
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS lokasi_lng DOUBLE PRECISION NOT NULL DEFAULT 101.4479;
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS radius_meters INTEGER NOT NULL DEFAULT 200;
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS jam_masuk_mulai TEXT NOT NULL DEFAULT '06:30';
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS jam_masuk_selesai TEXT NOT NULL DEFAULT '08:00';
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS toleransi_menit_terlambat INTEGER NOT NULL DEFAULT 15;
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS jam_pulang TEXT NOT NULL DEFAULT '15:30';
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS hari_aktif JSONB NOT NULL DEFAULT '["Senin","Selasa","Rabu","Kamis","Jumat"]'::jsonb;
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS wajib_foto BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS wajib_gps BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS custom_logo TEXT;
ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DROP TRIGGER IF EXISTS trg_app_settings_updated_at ON public.app_settings;
CREATE TRIGGER trg_app_settings_updated_at
  BEFORE UPDATE ON public.app_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4. Pastikan baris konfigurasi awal id=1 ada (tanpa menimpa pengaturan yang sudah disimpan)
INSERT INTO public.app_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- 5. Pastikan hak akses & Row Level Security (RLS) aman
-- Seluruh operasi tulis/baca data sensitif dan pengaturan dilakukan lewat backend Vercel (/api/*)
-- yang menggunakan SUPABASE_SERVICE_ROLE_KEY setelah verifikasi peran admin/guru.
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

GRANT ALL ON TABLE public.app_settings TO service_role;
REVOKE ALL ON TABLE public.app_settings FROM anon;

DROP POLICY IF EXISTS "service_role_full_access_app_settings" ON public.app_settings;
CREATE POLICY "service_role_full_access_app_settings"
  ON public.app_settings
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- Kebijakan baca khusus untuk user authenticated (jika memakai Supabase Auth di masa depan), tetap melarang anon & non-admin menulis
DROP POLICY IF EXISTS "authenticated_read_app_settings" ON public.app_settings;
CREATE POLICY "authenticated_read_app_settings"
  ON public.app_settings
  FOR SELECT
  TO authenticated
  USING (true);

-- 6. Paksa PostgREST memperbarui schema cache agar 'public.app_settings' langsung terbaca oleh API
NOTIFY pgrst, 'reload schema';
NOTIFY pgrst, 'reload config';
