import express from 'express';
import { STUDIOS, all, get, newLinkKey, newToken, run, verifyPassword, withTransaction } from '../db.js';
import { httpError } from '../sheet.js';
import { asyncRoute, requireUser, requireManager } from '../http/middleware.js';

// Signing in: username and password, or a studio's link, and the links themselves.
export function authRoutes() {
  const router = express.Router();

  router.post('/api/login', asyncRoute((req, res) => {
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');
    const user = get('SELECT username, password, role, display_name, studio_id FROM users WHERE username = ?', username);
    if (!user || !verifyPassword(password, user.password)) {
      throw httpError('שם משתמש או סיסמה שגויים', 401);
    }
    const token = newToken();
    run(
      'INSERT INTO sessions (token, username, created_at) VALUES (?, ?, ?)',
      token,
      user.username,
      new Date().toISOString(),
    );
    res.json({
      token,
      user: { username: user.username, role: user.role, display_name: user.display_name, studio: user.studio_id || null },
    });
  }));

  // A studio's link works like a shared sheet: whoever has it opens that studio's sheet as its secretary.
  router.post('/api/link', asyncRoute((req, res) => {
    const key = String(req.body.key || '');
    const link = key ? get('SELECT studio_id FROM studio_links WHERE link_key = ?', key) : null;
    const user = link
      ? get("SELECT username, role, display_name, studio_id FROM users WHERE studio_id = ? AND role = 'secretary'", link.studio_id)
      : null;
    if (!user) throw httpError('הקישור הזה כבר לא בתוקף. צריך לבקש קישור חדש מהמנהלת.', 404);
    const token = newToken();
    run('INSERT INTO sessions (token, username, created_at) VALUES (?, ?, ?)', token, user.username, new Date().toISOString());
    res.json({
      token,
      user: { username: user.username, role: user.role, display_name: user.display_name, studio: user.studio_id },
    });
  }));

  router.get('/api/links', requireUser, requireManager, asyncRoute((req, res) => {
    const keys = new Map(all('SELECT studio_id, link_key FROM studio_links').map((row) => [row.studio_id, row.link_key]));
    res.json({ links: STUDIOS.map((studio) => ({ studio: studio.id, name: studio.name, key: keys.get(studio.id) || '' })) });
  }));

  // A new link cuts off everyone who came in through the old one.
  router.post('/api/links/:studio/renew', requireUser, requireManager, asyncRoute((req, res) => {
    const studio = STUDIOS.find((item) => item.id === req.params.studio);
    if (!studio) throw httpError('אין סטודיו כזה', 404);
    const key = newLinkKey();
    withTransaction(() => {
      run(
        'INSERT INTO studio_links (studio_id, link_key) VALUES (?, ?) ON CONFLICT(studio_id) DO UPDATE SET link_key = excluded.link_key',
        studio.id,
        key,
      );
      run("DELETE FROM sessions WHERE username IN (SELECT username FROM users WHERE studio_id = ? AND role = 'secretary')", studio.id);
    });
    res.json({ studio: studio.id, name: studio.name, key });
  }));

  router.post('/api/logout', requireUser, asyncRoute((req, res) => {
    const token = (req.headers.authorization || '').slice(7);
    run('DELETE FROM sessions WHERE token = ?', token);
    res.json({ ok: true });
  }));

  return router;
}
