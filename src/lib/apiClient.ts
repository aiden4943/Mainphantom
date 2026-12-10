import { auth } from './firebase';
import { friendlyErrorMessage } from './firestoreErrors';

export function makeRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function callApi<T = Record<string, unknown>>(
  endpoint: string,
  payload: Record<string, unknown>,
  options?: { retries?: number; includeRequestId?: boolean }
): Promise<T> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in first.');
  }

  const token = await user.getIdToken();
  const body = options?.includeRequestId !== false
    ? { requestId: payload.requestId || makeRequestId(), ...payload }
    : payload;

  const maxRetries = options?.retries ?? 2;
  let lastError: Error = new Error('Request failed');

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await fetch(`/api/${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });

      const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      if (resp.ok) {
        return data as T;
      }

      // Retry only on transient gateway/timeout responses
      if ((resp.status === 502 || resp.status === 504) && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
        continue;
      }

      throw new Error(friendlyErrorMessage(data.error || `Request error (${resp.status})`));
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < maxRetries && lastError.message.toLowerCase().includes('fetch')) {
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
        continue;
      }
      throw new Error(friendlyErrorMessage(lastError));
    }
  }

  throw lastError;
}
