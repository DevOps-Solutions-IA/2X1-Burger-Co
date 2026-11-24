/**
 * Nullable read for NestJS recipe endpoints only. Express sends HTTP 200 with
 * an empty body for a missing recipe. All HTTP errors remain fail-closed.
 * Keep the shared owner-pinned HTTP client untouched.
 */
import {
  ApiError, expireCurrentSession, getStoredAccessToken, resolveApiUrl, tryRefreshToken,
} from './api';

export async function parseOptionalJsonResponse<T>(
  response: Pick<Response, 'text'>,
): Promise<T | null> {
  const raw = await response.text();
  if (raw.trim().length === 0) return null;
  return JSON.parse(raw) as T;
}

export async function apiFetchNullableRecipe<T>(path: string): Promise<T | null> {
  // Only allow explicitly supported recipe GET routes.
  if (!/^\/recipes\/[a-zA-Z0-9_-]+(?:\/bundle)?$/.test(path)) {
    throw new ApiError('Ruta de receta no permitida.', 400);
  }

  async function readWithAuth(retriedAfterRefresh: boolean): Promise<T | null> {
    const headers = new Headers({ Accept: 'application/json' });
    const token = getStoredAccessToken();
    if (token) headers.set('Authorization', 'Bearer ' + token);

    let response: Response;
    try {
      response = await fetch(resolveApiUrl() + path, {
        method: 'GET',
        headers,
        credentials: 'include',
        cache: 'no-store',
      });
    } catch {
      throw new ApiError('No hay conexión con el servidor. La receta no se ha modificado.', 0);
    }

    if (response.status === 401) {
      if (retriedAfterRefresh) {
        expireCurrentSession('expired');
        throw new ApiError('Tu sesión expiró. Inicia sesión nuevamente.', 401);
      }
      const refreshed = await tryRefreshToken();
      if (refreshed) return readWithAuth(true);
      throw new ApiError('No se pudo validar la sesión. Inicia sesión o vuelve a intentar.', 401);
    }
    if (!response.ok) {
      const message = await response.json().then((body: unknown) => {
        if (body && typeof body === 'object' && 'message' in body) {
          const value = body.message;
          if (typeof value === 'string' && value.length < 500) return value;
        }
        return null;
      }).catch(() => null);
      throw new ApiError(
        message ?? (response.status === 403
          ? 'No tienes permisos para consultar esta receta.'
          : 'No se pudo cargar la receta o sus componentes.'),
        response.status,
      );
    }
    // Malformed nonempty JSON still rejects the query, protecting saved data.
    return parseOptionalJsonResponse<T>(response);
  }

  return readWithAuth(false);
}
