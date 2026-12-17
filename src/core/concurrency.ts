interface QueueEntry {
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export class ConcurrencyManager {
  private activeCount = 0;
  private readonly maxConcurrent: number;
  private queue: QueueEntry[] = [];

  constructor(max?: number) {
    const envMax = parseInt(process.env.MAX_CONCURRENT || '2', 10);
    const configuredMax = max ?? envMax;
    this.maxConcurrent =
      Number.isSafeInteger(configuredMax) && configuredMax > 0 ? configuredMax : 2;
  }

  get active(): number {
    return this.activeCount;
  }

  get max(): number {
    return this.maxConcurrent;
  }

  get pending(): number {
    return this.queue.length;
  }

  /**
   * Acquires a concurrency execution slot.
   * If all slots are in use, waits until one is freed.
   */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }

    if (this.activeCount < this.maxConcurrent) {
      this.activeCount++;
      return () => this.release();
    }

    return new Promise<() => void>((resolve, reject) => {
      const entry: QueueEntry = { resolve, reject, signal };
      entry.onAbort = () => {
        this.queue = this.queue.filter((queued) => queued !== entry);
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      };

      signal?.addEventListener('abort', entry.onAbort, { once: true });
      this.queue.push(entry);

      if (signal?.aborted) {
        entry.onAbort();
      }
    });
  }

  private release(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    while (this.queue.length > 0 && this.activeCount < this.maxConcurrent) {
      const next = this.queue.shift();
      if (next) {
        if (next.signal && next.onAbort) {
          next.signal.removeEventListener('abort', next.onAbort);
        }
        if (next.signal?.aborted) {
          next.reject(new DOMException('The operation was aborted.', 'AbortError'));
          continue;
        }
        this.activeCount++;
        next.resolve(() => this.release());
      }
      break;
    }
  }
}

// Global singleton instance for the server runtime
export const downloadQueue = new ConcurrencyManager();
