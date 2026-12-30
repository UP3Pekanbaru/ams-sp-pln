export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest(path, options = {}) {
  const { method = 'GET', body, isMultipart = false, onUnauthorized } = options;
  const headers = {};
  let reqBody = body;

  if (body && !isMultipart && typeof body !== 'string') {
    headers['Content-Type'] = 'application/json';
    reqBody = JSON.stringify(body);
  }

  const res = await fetch(path, {
    method,
    headers,
    body: reqBody,
    credentials: 'same-origin',
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : null;

  if (!res.ok) {
    if (res.status === 401 && typeof onUnauthorized === 'function') {
      onUnauthorized();
    }
    throw new ApiError((data && data.error) || `Permintaan gagal (${res.status})`, res.status);
  }

  return data;
}
