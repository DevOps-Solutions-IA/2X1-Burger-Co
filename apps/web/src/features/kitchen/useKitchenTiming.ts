'use client';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api';
import { type KitchenTiming } from './kitchen-display';
export function useKitchenTiming() {
  return useQuery({
    queryKey: ['kitchen-timing'],
    queryFn: async ({ signal }) => {
      const v = await apiFetch<KitchenTiming & { source: string }>('/settings/kitchen-timing', { signal, cache: 'no-store' });
      if (!Number.isInteger(v.attention) || !Number.isInteger(v.delayed) || v.attention < 1 || v.delayed > 180 || v.attention >= v.delayed) throw new Error('KITCHEN_TIMING_INVALID');
      return v;
    },
    refetchInterval: 15000, refetchOnWindowFocus: true, retry: false,
  });
}
