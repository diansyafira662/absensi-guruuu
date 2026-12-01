'use strict';

const { createClient } = require('@supabase/supabase-js');

function getDbConfig() {
  const url = (process.env.SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || '').trim();
  const missing = [];
  if (!url) missing.push('SUPABASE_URL');
  if (!serviceKey) missing.push('SUPABASE_SERVICE_ROLE_KEY');

  return {
    url,
    serviceKey,
    anonKey,
    configured: missing.length === 0,
    missing,
  };
}

function getSupabaseAdmin() {
  const cfg = getDbConfig();
  if (!cfg.configured) {
    const err = new Error(
      `Database pusat belum dikonfigurasi. Variabel lingkungan yang belum diisi: ${cfg.missing.join(', ')}`
    );
    err.code = 'DB_NOT_CONFIGURED';
    err.statusCode = 503;
    throw err;
  }

  return createClient(cfg.url, cfg.serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: (input, init = {}) =>
        fetch(input, { ...init, cache: 'no-store' }),
    },
  });
}

async function bumpSyncSignal(supabase, scope = 'global') {
  const now = new Date().toISOString();
  const version = Date.now();
  try {
    await supabase
      .from('sync_signals')
      .upsert(
        [
          { scope, version, updated_at: now },
          ...(scope !== 'global' ? [{ scope: 'global', version, updated_at: now }] : []),
        ],
        { onConflict: 'scope' }
      );
  } catch (err) {
    console.warn('[sync_signals] warning:', err?.message || err);
  }
}

async function writeLog(supabase, actor, aksi, keterangan) {
  try {
    await supabase.from('log_aktivitas').insert({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      waktu: new Date().toISOString(),
      actor: actor || 'Admin',
      aksi,
      keterangan,
    });
  } catch (err) {
    console.warn('[log_aktivitas] warning:', err?.message || err);
  }
}

module.exports = {
  getDbConfig,
  getSupabaseAdmin,
  bumpSyncSignal,
  writeLog,
};
