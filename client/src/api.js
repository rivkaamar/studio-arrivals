const TOKEN_KEY = 'studio-arrivals-token';

// A studio link looks like /s/<key>. The page trades the key for a session on every load,
// and keeps that session only in memory, so it never mixes with the manager's login in the same browser.
const LINK_KEY = (window.location.pathname.match(/^\/s\/([\w-]+)\/?$/) || [])[1] || '';
let linkToken = '';

export function getLinkKey() {
  return LINK_KEY;
}

export function getToken() {
  if (LINK_KEY) return linkToken;
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setToken(token) {
  if (LINK_KEY) {
    linkToken = token;
    return;
  }
  localStorage.setItem(TOKEN_KEY, token);
}

const STUDIO_KEY = 'studio-arrivals-studio';

// The manager chooses which studio's sheet she works on. Secretaries are fixed by the server.
export function getStudio() {
  if (LINK_KEY) return '';
  return localStorage.getItem(STUDIO_KEY) || '';
}

export function setStudio(id) {
  localStorage.setItem(STUDIO_KEY, id);
}

export function clearToken() {
  if (LINK_KEY) {
    linkToken = '';
    return;
  }
  localStorage.removeItem(TOKEN_KEY);
}

async function request(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const studio = getStudio();
  if (studio) headers['X-Studio'] = studio;
  let body = options.body;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await fetch(path, { ...options, headers, body });
  const contentType = response.headers.get('content-type') || '';
  if (response.status === 401 && path !== '/api/login' && path !== '/api/link') {
    clearToken();
    window.dispatchEvent(new Event('studio-unauthorized'));
  }
  if (!response.ok) {
    let message = 'שגיאה';
    if (contentType.includes('application/json')) {
      const data = await response.json();
      message = data.error || message;
    }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  if (contentType.includes('application/json')) return response.json();
  return response;
}

export const api = {
  get: (path) => request(path),
  post: (path, body) => request(path, { method: 'POST', body }),
  put: (path, body) => request(path, { method: 'PUT', body }),
  del: (path) => request(path, { method: 'DELETE' }),
};

export async function downloadFile(path, filename) {
  const response = await request(path);
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
