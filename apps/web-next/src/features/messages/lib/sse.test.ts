import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEventSource } from '@/test/fake-event-source';
import { subscribeSse, type SseStatus } from './sse';

describe('subscribeSse', () => {
  beforeEach(() => {
    FakeEventSource.reset();
    vi.stubGlobal('EventSource', FakeEventSource);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    FakeEventSource.reset();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });

  it('sends cookies, parses ready and domain events, and closes cleanly', () => {
    const onEvent = vi.fn();
    const onReady = vi.fn();
    const statuses: SseStatus[] = [];
    const subscription = subscribeSse({
      url: '/api/network/streams/web/rooms/room_1',
      events: ['room.message.created'],
      onEvent,
      onReady,
      onStatus: (status) => statuses.push(status),
    });

    const source = FakeEventSource.instances[0]!;
    expect(source.url).toBe('/api/network/streams/web/rooms/room_1');
    expect(source.withCredentials).toBe(true);

    source.emit('ready', { streamKey: 'room:room_1', headSeq: '4' });
    expect(onReady).toHaveBeenCalledWith({ streamKey: 'room:room_1', headSeq: '4' });

    source.emit('room.message.created', { seq: '5' }, '5');
    expect(onEvent).toHaveBeenCalledWith('room.message.created', { seq: '5' }, '5');

    subscription.close();
    expect(source.closed).toBe(true);
    expect(statuses.at(-1)).toBe('closed');
  });

  it('backs off exponentially and marks degraded after repeated failures', () => {
    vi.useFakeTimers();
    const statuses: SseStatus[] = [];
    const subscription = subscribeSse({
      url: '/stream',
      events: [],
      onEvent: vi.fn(),
      onStatus: (status) => statuses.push(status),
      reconnectBaseMs: 1_000,
      reconnectMaxMs: 30_000,
      fallbackAfter: 3,
    });

    FakeEventSource.instances[0]!.fail();
    vi.advanceTimersByTime(999);
    expect(FakeEventSource.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.instances).toHaveLength(2);

    FakeEventSource.instances[1]!.fail();
    vi.advanceTimersByTime(1_999);
    expect(FakeEventSource.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.instances).toHaveLength(3);

    FakeEventSource.instances[2]!.fail();
    expect(statuses).toContain('degraded');
    vi.advanceTimersByTime(3_999);
    expect(FakeEventSource.instances).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.instances).toHaveLength(4);
    subscription.close();
  });

  it('pauses while the page is hidden and reconnects when visible', () => {
    vi.useFakeTimers();
    const statuses: SseStatus[] = [];
    const subscription = subscribeSse({
      url: '/stream',
      events: [],
      onEvent: vi.fn(),
      onStatus: (status) => statuses.push(status),
    });
    const first = FakeEventSource.instances[0]!;

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(first.closed).toBe(true);
    expect(statuses.at(-1)).toBe('paused');
    vi.advanceTimersByTime(30_000);
    expect(FakeEventSource.instances).toHaveLength(1);

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeEventSource.instances).toHaveLength(2);
    subscription.close();
  });

  it('resumes from the last event id and clears it for a fresh restart', () => {
    vi.useFakeTimers();
    const subscription = subscribeSse({
      url: '/stream?room=1',
      events: ['room.message.created'],
      onEvent: vi.fn(),
    });
    const first = FakeEventSource.instances[0]!;
    first.emit('ready', { headSeq: '4' }, '4');
    first.emit('room.message.created', { seq: '5' }, '5');
    first.fail();

    vi.advanceTimersByTime(1_000);
    expect(FakeEventSource.instances[1]?.url).toBe('/stream?room=1&afterSeq=5');

    subscription.restart(0, { fresh: true });
    expect(FakeEventSource.instances[2]?.url).toBe('/stream?room=1');
    subscription.close();
  });

  it('reports degraded immediately when EventSource is unavailable', () => {
    vi.stubGlobal('EventSource', undefined);
    const statuses: SseStatus[] = [];
    const subscription = subscribeSse({
      url: '/stream',
      events: [],
      onEvent: vi.fn(),
      onStatus: (status) => statuses.push(status),
    });
    expect(statuses).toContain('degraded');
    subscription.close();
  });

  it('restart drops the current connection after the requested delay', () => {
    vi.useFakeTimers();
    const subscription = subscribeSse({
      url: '/stream',
      events: [],
      onEvent: vi.fn(),
    });
    const first = FakeEventSource.instances[0]!;
    subscription.restart(1_000);
    expect(first.closed).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(FakeEventSource.instances).toHaveLength(2);
    subscription.close();
  });
});
