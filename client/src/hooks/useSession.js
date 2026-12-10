import { useCallback, useEffect, useState } from 'react';
import { api, clearToken, getLinkKey, getStudio, getToken, setToken } from '../api';

// How often the sheet asks the server for changes made by others (another secretary, the bot).
const POLL_MS = 4000;

// The signed-in user and the current studio's sheet: login, logout, studio links,
// and a poll that keeps the sheet up to date.
export function useSession({ onError }) {
  const [token, setTokenState] = useState(getToken);
  const [state, setState] = useState(null);
  const [booting, setBooting] = useState(Boolean(getToken()));
  const [loginError, setLoginError] = useState('');
  const [linkError, setLinkError] = useState('');

  const reload = useCallback(async () => {
    const data = await api.get('/api/state');
    setState(data);
    return data;
  }, []);

  useEffect(() => {
    const onUnauthorized = () => {
      setTokenState('');
      setState(null);
    };
    window.addEventListener('studio-unauthorized', onUnauthorized);
    return () => window.removeEventListener('studio-unauthorized', onUnauthorized);
  }, []);

  // On a studio link, trade the key for a session. This also runs again after a 401.
  useEffect(() => {
    const key = getLinkKey();
    if (!key || token || linkError) return undefined;
    let cancelled = false;
    api.post('/api/link', { key })
      .then((result) => {
        if (cancelled) return;
        setToken(result.token);
        setTokenState(result.token);
      })
      .catch((error) => {
        if (!cancelled) setLinkError(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [token, linkError]);

  useEffect(() => {
    if (!token) {
      setBooting(false);
      return undefined;
    }
    let cancelled = false;
    setBooting(true);
    reload()
      .catch((error) => {
        if (!cancelled && error.status !== 401) onError(error.message);
      })
      .finally(() => {
        if (!cancelled) setBooting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, reload, onError]);

  useEffect(() => {
    if (!token || state?.user.role === 'owner') return undefined;
    const timer = setInterval(() => {
      api.get('/api/state').then((data) => {
        // Ignore a poll that left before the manager switched studios.
        if (data.user.role === 'manager' && getStudio() && data.user.studio !== getStudio()) return;
        setState(data);
      }).catch(() => {});
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [token, state?.user.role]);

  async function login(username, password) {
    setLoginError('');
    try {
      const result = await api.post('/api/login', { username, password });
      setToken(result.token);
      setTokenState(result.token);
    } catch (error) {
      setLoginError(error.message);
    }
  }

  async function logout() {
    try {
      await api.post('/api/logout');
    } catch {
      // The local session is cleared either way.
    }
    clearToken();
    setTokenState('');
    setState(null);
  }

  return { token, state, booting, loginError, linkError, reload, login, logout };
}
