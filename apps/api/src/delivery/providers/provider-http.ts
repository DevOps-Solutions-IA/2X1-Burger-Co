import { DeliveryProviderError } from './provider-errors';
import type { DeliveryProviderWarning } from './provider-errors';
import { googleBudgetDispatchWindowAllowed, googleBudgetSkuForRequest, type GoogleBudgetAdmission } from './google-request-policy';

export async function fetchJsonWithTimeout<T>(
  provider: string,
  url: string,
  timeoutMs: number,
  unavailableWarning: DeliveryProviderWarning,
  init?: RequestInit,
  googleAdmission?: GoogleBudgetAdmission,
): Promise<T> {
  // Classify and dispatch the same private snapshot across asynchronous admission.
  const request: RequestInit = { ...init };
  let googleRequest = provider === 'google';
  try {
    const host = new URL(url).hostname.replace(/\.+$/, '');
    googleRequest ||= /(^|\.)(googleapis\.com|google\.com)$/.test(host);
  } catch { /* Invalid URLs are rejected by fetch below. */ }
  if (googleRequest) {
    request.headers = new Headers(request.headers);
    const sku = googleBudgetSkuForRequest(url, request);
    if (!sku || !googleAdmission || (request.body != null && typeof request.body !== 'string')
      || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || !googleBudgetDispatchWindowAllowed(new Date())) {
      throw new DeliveryProviderError('Google request admission unavailable', 'PROVIDER_USAGE_UNAVAILABLE', provider);
    }
    const startedAt = Date.now();
    try {
      await googleAdmission(sku);
    } catch (error) {
      if (error instanceof DeliveryProviderError) throw error;
      throw new DeliveryProviderError('Google request admission unavailable', 'PROVIDER_USAGE_UNAVAILABLE', provider);
    }
    const elapsed = Date.now() - startedAt;
    if (elapsed < 0 || elapsed > 15000 || !googleBudgetDispatchWindowAllowed(new Date())) {
      throw new DeliveryProviderError('Google reservation dispatch expired', 'PROVIDER_USAGE_UNAVAILABLE', provider);
    }
    timeoutMs = Math.min(timeoutMs, 10000);
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...request,
      redirect: 'error',
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new DeliveryProviderError(`${provider} responded ${response.status}`, unavailableWarning, provider);
    }

    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof DeliveryProviderError) {
      throw error;
    }

    throw new DeliveryProviderError(`${provider} unavailable`, unavailableWarning, provider);
  } finally {
    clearTimeout(timeout);
  }
}
