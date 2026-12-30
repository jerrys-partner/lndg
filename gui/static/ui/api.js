// API layer. Real mode talks to LNDg's existing /api/ endpoints with the
// Django session + CSRF token. Mock mode (?mock=1) never touches network.

import { mockApi } from './mock.js';

export const IS_MOCK = new URLSearchParams(location.search).get('mock') === '1';

function csrfToken() {
  return document.querySelector('meta[name="csrf-token"]')?.content || '';
}

async function call(method, path, body) {
  const res = await fetch(`/api/${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-CSRFToken': csrfToken(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const msg = data?.error || data?.detail || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.details = data?.details;
    throw err;
  }
  // Legacy endpoints may still return 200 + {error}; treat as failure.
  if (data && data.error) throw new Error(data.error);
  return data;
}

export const api = IS_MOCK ? mockApi : {
  get: path => call('GET', path),
  post: (path, body) => call('POST', path, body),
  put: (path, body) => call('PUT', path, body),
};
