import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debounce } from '../../src/host/debounce';

describe('debounce', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('runs once after things go quiet', () => {
    const action = vi.fn();
    const { call } = debounce(action, 100, 1000);
    call();
    vi.advanceTimersByTime(60);
    call();
    vi.advanceTimersByTime(99);
    expect(action).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('doesn’t wait forever when calls keep coming', () => {
    const action = vi.fn();
    const { call } = debounce(action, 100, 500);
    for (let i = 0; i < 12; i++) {
      call();
      vi.advanceTimersByTime(50);
    }
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('stops when disposed', () => {
    const action = vi.fn();
    const debounced = debounce(action, 100, 500);
    debounced.call();
    debounced.dispose();
    debounced.call();
    vi.advanceTimersByTime(1000);
    expect(action).not.toHaveBeenCalled();
  });
});
