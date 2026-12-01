'use strict';

const { sendJson } = require('./_lib/http');
const { getDbConfig, getSupabaseAdmin } = require('./_lib/supabase');
const { getGraphConfigStatus } = require('./_lib/graph');

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }

  const dbCfg = getDbConfig();
  const graphStatus = getGraphConfigStatus();
  let supabaseHost = null;
  if (dbCfg.url) {
    try { supabaseHost = new URL(dbCfg.url).host; } catch { supabaseHost = null; }
  }

  const result = {
    ok: false,
    timestamp: new Date().toISOString(),
    database: {
      configured: dbCfg.configured,
      connected: false,
      schemaMissing: false,
      supabaseHost,
      missingEnvVars: dbCfg.missing,
      error: null,
      hasAdmin: false,
    },
    excelGraph: {
      configured: graphStatus.configured,
      missingEnvVars: graphStatus.missingVars,
      targetLabel: graphStatus.targetLabel,
    },
    realtime: {
      enabled: Boolean(dbCfg.configured && dbCfg.anonKey),
      supabaseUrl: dbCfg.configured && dbCfg.anonKey ? dbCfg.url : null,
      anonKey: dbCfg.configured && dbCfg.anonKey ? dbCfg.anonKey : null,
    },
  };

  if (!dbCfg.configured) {
    result.database.error = `Environment variable belum lengkap: ${dbCfg.missing.join(', ')}`;
    return sendJson(res, 200, result);
  }

  try {
    const supabase = getSupabaseAdmin();
    const [{ data: settingsRow, error: settingsErr }, { count: adminCount, error: adminErr }] = await Promise.all([
      supabase.from('app_settings').select('id').eq('id', 1).maybeSingle(),
      supabase.from('admin_accounts').select('id', { count: 'exact', head: true }),
    ]);

    if (settingsErr) throw settingsErr;
    if (adminErr) throw adminErr;

    // Pastikan baris default id=1 tersedia jika tabel sudah dibuat tapi masih kosong
    if (!settingsRow) {
      await supabase.from('app_settings').upsert({ id: 1 }, { onConflict: 'id', ignoreDuplicates: true });
    }

    result.ok = true;
    result.database.connected = true;
    result.database.hasAdmin = (adminCount || 0) > 0 || Boolean(
      process.env.INITIAL_ADMIN_USERNAME && process.env.INITIAL_ADMIN_PASSWORD
    );
    return sendJson(res, 200, result);
  } catch (err) {
    const rawMsg = err?.message || 'Gagal terhubung ke database Supabase.';
    const isSchemaMissing =
      err?.code === 'PGRST205' ||
      rawMsg.includes('schema cache') ||
      rawMsg.includes('does not exist');
    result.database.schemaMissing = isSchemaMissing;
    result.database.error = isSchemaMissing
      ? `${rawMsg}. Pastikan file SQL migrasi (001_initial_schema.sql & 002_fix_app_settings_and_schema_cache.sql) sudah dijalankan di SQL Editor Supabase (${supabaseHost || 'project Anda'}).`
      : rawMsg;
    return sendJson(res, 200, result);
  }
};
