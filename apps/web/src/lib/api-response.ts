/**
 * A few NestJS read routes intentionally return null for a missing record.
 * Its Express adapter sends an empty HTTP 200 body for null, which is not JSON.
 * Only call this parser after checking response.ok and only for explicitly
 * nullable, read-only endpoints. Never turn failed requests into null.
 */
export async function parseOptionalJsonResponse<T>(response: Pick<Response, 'text'>): Promise<T | null> {
  const raw = await response.text();
  if (raw.trim().length === 0) return null;
  return JSON.parse(raw) as T;
}
