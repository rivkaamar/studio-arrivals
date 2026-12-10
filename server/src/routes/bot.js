import express from 'express';
import { botKeyInfo, newBotKey, removeBotKey } from '../db.js';
import { asyncRoute, requireUser, requireManager } from '../http/middleware.js';

export function botKeyRoutes() {
  const router = express.Router();

  // The bot connector's key. The key itself is shown only here, once.
  router.get('/api/bot-key', requireUser, requireManager, asyncRoute((req, res) => {
    res.json(botKeyInfo());
  }));

  router.post('/api/bot-key', requireUser, requireManager, asyncRoute((req, res) => {
    const key = newBotKey();
    res.json({ ...botKeyInfo(), key });
  }));

  router.delete('/api/bot-key', requireUser, requireManager, asyncRoute((req, res) => {
    removeBotKey();
    res.json(botKeyInfo());
  }));

  return router;
}
