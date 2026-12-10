import { useState } from 'react';

// Quick sign-in buttons for each role: on the dev server, and in the public demo
// (built with VITE_DEMO=1, on its own server with sample data only).
const DEMO = import.meta.env.DEV || import.meta.env.VITE_DEMO === '1';

export default function Login({ onSubmit, error }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  function submit(event) {
    event.preventDefault();
    onSubmit(username.trim(), password);
  }

  function enterAs(role) {
    setUsername(role);
    setPassword(role);
    onSubmit(role, role);
  }

  return (
    <main className="login-page">
      <form className="login-card" onSubmit={submit}>
        <div className="login-mark" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <h1>הגעות לאומית</h1>
        <p className="login-sub">
          {DEMO ? 'ניהול הגעות מול התחייבויות לאומית. גרסת הדגמה עם נתוני דוגמה בלבד.' : 'ניהול הגעות מול התחייבויות לאומית.'}
        </p>
        <label>
          שם משתמש
          <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" />
        </label>
        <label>
          סיסמה
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
          />
        </label>
        {error ? <p className="login-error">{error}</p> : null}
        <button className="primary" type="submit">כניסה</button>
        {DEMO ? (
        <div className="login-demo">
          <button type="button" onClick={() => enterAs('inshape')}>מזכירה · אינשייפ</button>
          <button type="button" onClick={() => enterAs('mix')}>מזכירה · סטודיו מיקס</button>
          <button type="button" onClick={() => enterAs('beitar')}>מזכירה · ביתר 2</button>
          <button type="button" onClick={() => enterAs('manager')}>כניסה כמנהלת</button>
          <button type="button" onClick={() => enterAs('owner')}>הלוח שלי</button>
        </div>
        ) : null}
      </form>
    </main>
  );
}
