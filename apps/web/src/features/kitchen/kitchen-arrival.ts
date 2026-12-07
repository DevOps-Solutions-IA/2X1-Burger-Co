import type { KitchenAudio } from './kitchen-audio';

export type KitchenAlertStatus = 'checking' | 'ready' | 'blocked' | 'unavailable';
export type KitchenAlertFailure = 'audio-unavailable' | 'autoplay' | 'resume-timeout' |
  'playback-timeout' | 'playback-failed' | 'queue-capacity' | 'seen-capacity';

export interface KitchenAlertSnapshot {
  orders: readonly { id: string; openedAt: string }[];
  /** Successful network snapshot marker: 0 if absent, increasing on fresh success, unchanged while cached. */
  snapshotAt: number;
  healthy: boolean;
  continuityKey: number;
  sessionKey?: string | null;
}

interface AlertTimers {
  setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}

interface ArrivalOptions {
  createAudio: () => KitchenAudio | null;
  /** Snapshot marker already present on the board's first client render; not a wall-clock mount time. */
  baselineAfterSnapshotAt?: number;
  onStatusChange?: (status: KitchenAlertStatus) => void;
  timers?: AlertTimers;
  maxSeen?: number;
  maxPending?: number;
}

type OperationResult = 'ok' | 'failed' | 'timeout' | 'cancelled';

export function createKitchenArrivalController(options: ArrivalOptions) {
  const timers: AlertTimers = options.timers ?? {
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (timer) => clearTimeout(timer),
  };
  const maxSeen = Math.min(10000, Math.max(1, Math.floor(options.maxSeen ?? 10000)));
  const maxPending = Math.min(32, Math.max(1, Math.floor(options.maxPending ?? 32)));
  const seen = new Set<string>();
  let status: KitchenAlertStatus = 'checking';
  let failure: KitchenAlertFailure | null = null;
  let audio: KitchenAudio | null = null;
  let unsubscribe: (() => void) | undefined;
  let started = false;
  let disposed = false;
  let limited = false;
  let continuityKey: number | undefined;
  let sessionKey: string | null | undefined;
  const startupSnapshotAt = options.baselineAfterSnapshotAt ?? 0;
  let lastSnapshotAt = Number.isFinite(startupSnapshotAt) ? Math.max(0, startupSnapshotAt) : 0;
  let baselineNeeded = true;
  let pending = 0;
  let playing = false;
  let playbackGeneration = 0;
  let setupGeneration = 0;
  let playbackAbort: AbortController | undefined;
  let setupAbort: AbortController | undefined;

  function setStatus(next: KitchenAlertStatus, reason: KitchenAlertFailure | null = null) {
    if (disposed) return;
    const changed = status !== next;
    status = next;
    failure = reason;
    if (changed) options.onStatusChange?.(next);
  }

  function bounded(operation: () => Promise<void>, ms: number, signal: AbortSignal): Promise<OperationResult> {
    return new Promise((resolve) => {
      let finished = false;
      const finish = (result: OperationResult) => {
        if (finished) return;
        finished = true;
        timers.clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        resolve(result);
      };
      const cancel = () => finish('cancelled');
      const timer = timers.setTimeout(() => finish('timeout'), ms);
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) { cancel(); return; }
      try {
        // Invoke synchronously: deferring resume through a promise loses the setup gesture.
        void operation().then(() => finish('ok'), () => finish('failed'));
      } catch {
        finish('failed');
      }
    });
  }

  function cancelPlayback() {
    playbackGeneration++;
    playbackAbort?.abort();
    playbackAbort = undefined;
    pending = 0;
    playing = false;
  }

  function limit(reason: 'seen-capacity' | 'queue-capacity') {
    limited = true;
    cancelPlayback();
    setupGeneration++;
    setupAbort?.abort();
    setupAbort = undefined;
    // Do not evict individual IDs: they could reappear and falsely sound as arrivals.
    seen.clear();
    baselineNeeded = true;
    setStatus('unavailable', reason); // Latched until the board is remounted.
  }

  function pump() {
    if (disposed || playing || pending === 0 || status !== 'ready' || !audio) return;
    if (audio.state() !== 'running') {
      cancelPlayback();
      setStatus(audio.state() === 'closed' ? 'unavailable' : 'blocked', 'audio-unavailable');
      return;
    }
    playing = true;
    const generation = playbackGeneration;
    const abort = new AbortController();
    playbackAbort = abort;
    void bounded(() => audio!.play(abort.signal), 1500, abort.signal).then((result) => {
      if (disposed || generation !== playbackGeneration || result === 'cancelled') return;
      if (result !== 'ok') {
        cancelPlayback();
        setStatus(audio?.state() === 'suspended' ? 'blocked' : 'unavailable',
          result === 'timeout' ? 'playback-timeout' : 'playback-failed');
        return;
      }
      playing = false;
      playbackAbort = undefined;
      pending--;
      pump();
    });
  }

  function enableAudio(): Promise<void> {
    if (disposed || limited || !audio) return Promise.resolve();
    cancelPlayback();
    setupAbort?.abort();
    const generation = ++setupGeneration;
    const abort = new AbortController();
    setupAbort = abort;
    setStatus('checking');
    return bounded(() => audio!.resume(), 1000, abort.signal).then((result) => {
      if (disposed || generation !== setupGeneration || result === 'cancelled') return;
      setupAbort = undefined;
      const state = audio!.state();
      if (state === 'closed') setStatus('unavailable', 'audio-unavailable');
      else if (result === 'ok' && state === 'running') setStatus('ready');
      else if (result === 'failed' && state === 'running') setStatus('unavailable', 'audio-unavailable');
      else setStatus('blocked', result === 'timeout' ? 'resume-timeout' : 'autoplay');
    });
  }

  return {
    start() {
      if (started || disposed) return;
      started = true;
      try {
        audio = options.createAudio();
        if (!audio) { setStatus('unavailable', 'audio-unavailable'); return; }
        unsubscribe = audio.onStateChange(() => {
          if (disposed || limited || !audio || audio.state() === 'running') return;
          cancelPlayback();
          if (audio.state() === 'closed') setStatus('unavailable', 'audio-unavailable');
          else if (status === 'ready') setStatus('blocked', 'autoplay');
        });
        // One automatic probe; no tones, retries or permission workarounds during setup.
        void enableAudio();
      } catch {
        setStatus('unavailable', 'audio-unavailable');
      }
    },
    observe(snapshot: KitchenAlertSnapshot) {
      if (disposed) return;
      if (snapshot.sessionKey !== undefined && snapshot.sessionKey !== sessionKey) {
        sessionKey = snapshot.sessionKey;
        seen.clear();
        cancelPlayback();
        baselineNeeded = true;
        if (limited) {
          limited = false;
          void enableAudio();
        }
      }
      if (limited) return;
      if ((continuityKey !== undefined && snapshot.continuityKey !== continuityKey) || !snapshot.healthy) {
        cancelPlayback();
        // Rebaseline silently without forgetting IDs already observed before the gap.
        baselineNeeded = true;
      }
      continuityKey = snapshot.continuityKey;
      // Retain the high-water timestamp across gaps. Cached data cannot re-arm this board.
      if (!Number.isFinite(snapshot.snapshotAt) || snapshot.snapshotAt <= lastSnapshotAt) return;
      if (!snapshot.healthy) { lastSnapshotAt = snapshot.snapshotAt; return; }
      lastSnapshotAt = snapshot.snapshotAt;
      let arrivals = 0;
      // This detects first-observed IDs, not guaranteed business creation events.
      for (const { id } of snapshot.orders) {
        if (seen.has(id)) continue;
        if (seen.size >= maxSeen) { limit('seen-capacity'); return; }
        seen.add(id);
        arrivals++;
      }
      if (baselineNeeded) { baselineNeeded = false; return; }
      if (status !== 'ready') return; // Seen while blocked/checking is never replayed.
      if (pending + arrivals > maxPending) { limit('queue-capacity'); return; }
      pending += arrivals;
      pump();
    },
    enableAudio,
    getState: () => ({ status, failure, seenCount: seen.size, pendingCount: pending }),
    dispose() {
      if (disposed) return;
      disposed = true;
      setupGeneration++;
      setupAbort?.abort();
      setupAbort = undefined;
      cancelPlayback();
      seen.clear();
      unsubscribe?.();
      audio?.close();
      audio = null;
    },
  };
}
