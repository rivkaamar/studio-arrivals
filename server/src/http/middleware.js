// What every route shares: async errors go to the error handler, file uploads,
// and the checks for who is signed in and what she may do.
import multer from 'multer';
import { STUDIOS, get } from '../db.js';
import { httpError } from '../sheet.js';


export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

export function asyncRoute(fn) {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => fn(req, res, next))
      .catch(next);
  };
}

// The manager and the owner are one admin: the same sheets, the same board.
export const isAdmin = (role) => role === 'manager' || role === 'owner';

// Who made a change, for the change log.
export const actor = (req) => req.user.username;

export const requireUser = asyncRoute((req, res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const session = token
    ? get(
        `SELECT u.username, u.role, u.display_name, u.studio_id
         FROM sessions s JOIN users u ON u.username = s.username
         WHERE s.token = ?`,
        token,
      )
    : null;
  if (!session) throw httpError('נדרשת התחברות', 401);
  const { studio_id: ownStudio, ...user } = session;
  req.user = user;
  // A secretary always works on her own studio. The manager (or owner) picks one with X-Studio.
  if (ownStudio) {
    req.studio = ownStudio;
  } else if (isAdmin(user.role)) {
    const requested = String(req.headers['x-studio'] || '');
    req.studio = STUDIOS.some((studio) => studio.id === requested) ? requested : STUDIOS[0].id;
  } else {
    req.studio = null;
  }
  req.user.studio = req.studio;
  next();
});

// Sheet routes need a studio. The owner board has its own routes.
export const requireSheet = (req, res, next) => {
  if (!req.studio) {
    next(httpError('אין גיליון למשתמש הזה', 403));
    return;
  }
  next();
};

export const requireManager = (req, res, next) => {
  if (!isAdmin(req.user.role)) {
    next(httpError('הפעולה הזו שמורה למנהלת', 403));
    return;
  }
  next();
};

export const requireOwner = (req, res, next) => {
  if (!isAdmin(req.user.role)) {
    next(httpError('הלוח שמור לבעלת הסטודיו', 403));
    return;
  }
  next();
};
