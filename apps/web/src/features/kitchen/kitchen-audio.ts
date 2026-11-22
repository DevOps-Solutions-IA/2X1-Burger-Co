export interface KitchenAudio {
  state(): 'running' | 'suspended' | 'closed';
  resume(): Promise<void>;
  play(signal: AbortSignal): Promise<void>;
  onStateChange(listener: () => void): () => void;
  close(): void;
}

export function createKitchenAudio(
  createContext?: () => AudioContext,
): KitchenAudio | null {
  if (!createContext && (typeof window === 'undefined' || !window.AudioContext)) return null;
  const context = createContext ? createContext() : new window.AudioContext();
  const active = new Set<() => void>();
  const listeners = new Set<() => void>();
  let closed = false;
  let attempted = false;
  let buffer: AudioBuffer | null = null;
  let loading: Promise<void> | undefined;
  let cancelLoad: (() => void) | undefined;

  function preload() {
    if (attempted || closed || typeof context.decodeAudioData !== 'function') return;
    attempted = true;
    const request = new AbortController();
    loading = new Promise<void>((resolve) => {
      let finished = false;
      const finish = (decoded: AudioBuffer | null) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (!decoded) request.abort();
        buffer = closed ? null : decoded;
        loading = undefined;
        cancelLoad = undefined;
        resolve();
      };
      // Bound fetch, body and decode together, leaving room inside the 1.5s playback guard.
      const timer = setTimeout(() => finish(null), 300);
      cancelLoad = () => finish(null);
      void (async () => {
        try {
          const response = await fetch('/audio/front-desk-bell.mp3', { signal: request.signal });
          if (finished) return;
          if (!response.ok) throw new Error('Bell unavailable');
          const bytes = await response.arrayBuffer();
          if (finished) return;
          const decoded = await context.decodeAudioData(bytes);
          if (!Number.isFinite(decoded.duration) || decoded.duration <= 0) throw new Error('Empty bell');
          finish(decoded);
        } catch {
          finish(null);
        }
      })();
    });
  }

  return {
    state: () => closed || context.state === 'closed' ? 'closed' :
      context.state === 'running' ? 'running' : 'suspended',
    // Browsers may block autoplay. Call resume directly from the setup click gesture.
    resume: () => {
      const resumed = context.resume();
      preload();
      return resumed;
    },
    onStateChange(listener) {
      listeners.add(listener);
      context.addEventListener('statechange', listener);
      return () => {
        listeners.delete(listener);
        context.removeEventListener('statechange', listener);
      };
    },
    play(signal) {
      if (signal.aborted) return Promise.resolve();
      if (closed || context.state !== 'running') return Promise.reject(new Error('Audio is not running'));
      return new Promise<void>((resolve, reject) => {
        let source: AudioScheduledSourceNode | undefined;
        let gain: GainNode | undefined;
        let settled = false;
        const finish = (stop: boolean) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', cancel);
          active.delete(cancel);
          if (source) {
            source.onended = null;
            if (stop) {
              try { source.stop(context.currentTime); } catch { /* Already stopped. */ }
            }
            source.disconnect();
          }
          gain?.disconnect();
        };
        const cancel = () => { finish(true); cancelLoad?.(); resolve(); };
        signal.addEventListener('abort', cancel, { once: true });
        active.add(cancel);
        const schedule = () => {
          if (settled) return;
          try {
            if (closed || context.state !== 'running') throw new Error('Audio is not running');
            const at = context.currentTime;
            if (buffer) {
              const bell = context.createBufferSource();
              source = bell;
              bell.buffer = buffer;
              bell.loop = false;
              gain = context.createGain();
              const duration = Math.min(0.9, buffer.duration);
              gain.gain.setValueAtTime(0.2, at);
              gain.gain.setValueAtTime(0.2, at + Math.max(0, duration - 0.06));
              gain.gain.linearRampToValueAtTime(0, at + duration);
              bell.connect(gain);
              gain.connect(context.destination);
              bell.onended = () => { finish(false); resolve(); };
              bell.start(at, 0, duration);
              bell.stop(at + duration);
              return;
            }
            const oscillator = context.createOscillator();
            source = oscillator;
            gain = context.createGain();
            oscillator.type = 'sine';
            oscillator.frequency.setValueAtTime(659.25, at);
            oscillator.frequency.setValueAtTime(880, at + 0.16);
            gain.gain.setValueAtTime(0, at);
            gain.gain.linearRampToValueAtTime(0.1, at + 0.012);
            gain.gain.linearRampToValueAtTime(0, at + 0.13);
            gain.gain.setValueAtTime(0, at + 0.16);
            gain.gain.linearRampToValueAtTime(0.08, at + 0.172);
            gain.gain.linearRampToValueAtTime(0, at + 0.3);
            oscillator.connect(gain);
            gain.connect(context.destination);
            oscillator.onended = () => { finish(false); resolve(); };
            oscillator.start(at);
            oscillator.stop(at + 0.31);
          } catch (error) {
            finish(true);
            reject(error);
          }
        };
        if (loading) void loading.then(schedule);
        else schedule();
      });
    },
    close() {
      if (closed) return;
      closed = true;
      cancelLoad?.();
      buffer = null;
      for (const cancel of active) cancel();
      for (const listener of listeners) context.removeEventListener('statechange', listener);
      listeners.clear();
      if (context.state !== 'closed') void context.close().catch(() => undefined);
    },
  };
}
