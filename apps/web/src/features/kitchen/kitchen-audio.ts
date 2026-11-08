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

  return {
    state: () => closed || context.state === 'closed' ? 'closed' :
      context.state === 'running' ? 'running' : 'suspended',
    // Browsers may block autoplay. Call resume directly from the setup click gesture.
    resume: () => context.resume(),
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
        let oscillator: OscillatorNode | undefined;
        let gain: GainNode | undefined;
        let settled = false;
        const finish = (stop: boolean) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', cancel);
          active.delete(cancel);
          if (oscillator) {
            oscillator.onended = null;
            if (stop) {
              try { oscillator.stop(context.currentTime); } catch { /* Already stopped. */ }
            }
            oscillator.disconnect();
          }
          gain?.disconnect();
        };
        const cancel = () => { finish(true); resolve(); };
        try {
          oscillator = context.createOscillator();
          gain = context.createGain();
          oscillator.type = 'sine';
          const at = context.currentTime;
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
          signal.addEventListener('abort', cancel, { once: true });
          active.add(cancel);
          oscillator.start(at);
          oscillator.stop(at + 0.31);
        } catch (error) {
          finish(true);
          reject(error);
        }
      });
    },
    close() {
      if (closed) return;
      closed = true;
      for (const cancel of active) cancel();
      for (const listener of listeners) context.removeEventListener('statechange', listener);
      listeners.clear();
      if (context.state !== 'closed') void context.close().catch(() => undefined);
    },
  };
}
