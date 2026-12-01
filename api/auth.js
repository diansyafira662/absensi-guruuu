'use strict';

const { sendJson, sendError, readBody } = require('./_lib/http');
const { getSupabaseAdmin, writeLog } = require('./_lib/supabase');
const { hashPassword, verifyPassword, signToken, requireAuth } = require('./_lib/auth');
const { mapGuruRow } = require('./_lib/mappers');

module.exports = async (req, res) => {
  try {
    const supabase = getSupabaseAdmin();

    if (req.method === 'GET') {
      const session = requireAuth(req, res);
      if (!session) return;
      return sendJson(res, 200, { ok: true, session });
    }

    if (req.method !== 'POST') {
      return sendError(res, 405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
    }

    const body = await readBody(req);
    const action = body.action || 'login';

    if (action === 'login') {
      const role = body.role === 'admin' ? 'admin' : 'guru';
      const username = String(body.username || '').trim();
      const password = String(body.password || '');

      if (!username || !password) {
        return sendError(res, 400, 'Username dan password wajib diisi.', 'BAD_REQUEST');
      }

      if (role === 'admin') {
        let { data: admin, error } = await supabase
          .from('admin_accounts')
          .select('*')
          .eq('username', username)
          .maybeSingle();

        if (error) throw error;

        // Bootstrap admin pertama dari Environment Variables jika tabel admin_accounts masih kosong
        if (!admin) {
          const { count } = await supabase
            .from('admin_accounts')
            .select('id', { count: 'exact', head: true });

          const initUser = (process.env.INITIAL_ADMIN_USERNAME || '').trim();
          const initPass = process.env.INITIAL_ADMIN_PASSWORD || '';
          const initNama = (process.env.INITIAL_ADMIN_NAME || 'Administrator').trim();

          if ((count || 0) === 0 && initUser && initPass) {
            if (username === initUser && password === initPass) {
              const newAdmin = {
                id: 'admin',
                username: initUser,
                password_hash: hashPassword(initPass),
                nama: initNama,
              };
              const { data: created, error: createErr } = await supabase
                .from('admin_accounts')
                .insert(newAdmin)
                .select('*')
                .single();
              if (createErr) throw createErr;
              admin = created;
              await writeLog(supabase, initNama, 'INIT_ADMIN', 'Akun administrator awal dibuat.');
            }
          } else if ((count || 0) === 0) {
            return sendError(
              res,
              503,
              'Akun administrator awal belum dikonfigurasi. Atur INITIAL_ADMIN_USERNAME dan INITIAL_ADMIN_PASSWORD di Environment Variables Vercel.',
              'ADMIN_NOT_CONFIGURED'
            );
          }
        }

        if (!admin) {
          return sendError(res, 401, 'Username atau password admin salah.', 'INVALID_CREDENTIALS');
        }

        const check = verifyPassword(password, admin.password_hash);
        if (!check.valid) {
          return sendError(res, 401, 'Username atau password admin salah.', 'INVALID_CREDENTIALS');
        }

        if (check.needsUpgrade) {
          await supabase
            .from('admin_accounts')
            .update({ password_hash: hashPassword(password) })
            .eq('id', admin.id);
        }

        const user = { id: admin.id, nama: admin.nama, username: admin.username, role: 'admin' };
        const token = signToken(user);
        return sendJson(res, 200, { ok: true, token, user, role: 'admin' });
      }

      // Login Guru
      const { data: guruRow, error: guruErr } = await supabase
        .from('guru')
        .select('*')
        .eq('username', username)
        .maybeSingle();

      if (guruErr) throw guruErr;
      if (!guruRow) {
        return sendError(res, 401, 'Username atau password tidak dikenali.', 'INVALID_CREDENTIALS');
      }

      const check = verifyPassword(password, guruRow.password_hash);
      if (!check.valid) {
        return sendError(res, 401, 'Username atau password tidak dikenali.', 'INVALID_CREDENTIALS');
      }

      if (guruRow.status_aktif === 'nonaktif') {
        return sendError(
          res,
          403,
          'Akun Anda berstatus non-aktif. Hubungi administrator.',
          'ACCOUNT_INACTIVE'
        );
      }

      if (check.needsUpgrade) {
        await supabase
          .from('guru')
          .update({ password_hash: hashPassword(password) })
          .eq('id', guruRow.id);
      }

      const user = { ...mapGuruRow(guruRow), role: 'guru' };
      const token = signToken({ id: user.id, nama: user.nama, username: user.username, role: 'guru' });
      return sendJson(res, 200, { ok: true, token, user, role: 'guru' });
    }

    if (action === 'change-password') {
      const session = requireAuth(req, res);
      if (!session) return;

      const oldPassword = String(body.oldPassword || '');
      const newPassword = String(body.newPassword || '');

      if (newPassword.length < 6) {
        return sendError(res, 400, 'Password baru minimal 6 karakter.', 'BAD_REQUEST');
      }

      const table = session.role === 'admin' ? 'admin_accounts' : 'guru';
      const { data: account, error } = await supabase
        .from(table)
        .select('id, password_hash, nama')
        .eq('id', session.id)
        .maybeSingle();

      if (error) throw error;
      if (!account) {
        return sendError(res, 404, 'Akun tidak ditemukan.', 'NOT_FOUND');
      }

      const check = verifyPassword(oldPassword, account.password_hash);
      if (!check.valid) {
        return sendError(res, 400, 'Password lama salah.', 'WRONG_PASSWORD');
      }

      const { error: updErr } = await supabase
        .from(table)
        .update({ password_hash: hashPassword(newPassword) })
        .eq('id', session.id);

      if (updErr) throw updErr;
      await writeLog(supabase, account.nama, 'UBAH_PASSWORD', `Password diperbarui oleh ${account.nama}`);
      return sendJson(res, 200, { ok: true, message: 'Password berhasil diubah.' });
    }

    return sendError(res, 400, 'Aksi tidak dikenal.', 'BAD_REQUEST');
  } catch (err) {
    return sendError(
      res,
      err.statusCode || 500,
      err.message || 'Terjadi kesalahan pada autentikasi.',
      err.code || 'INTERNAL_ERROR'
    );
  }
};
