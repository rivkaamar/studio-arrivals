import { useState } from 'react';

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
        <h1>הגעות לסדנאות</h1>
        <p className="login-sub">
          {import.meta.env.DEV ? 'ניהול הגעות מול התחייבויות לאומית. אב-טיפוס מקומי עם נתוני דוגמה.' : 'ניהול הגעות מול התחייבויות לאומית.'}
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
        {import.meta.env.DEV ? (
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
