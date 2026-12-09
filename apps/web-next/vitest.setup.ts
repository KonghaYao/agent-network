import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { server } from '@/lib/mock/server';
import { resetNetworkState } from '@/lib/mock/network-state';
import { resetContactState } from '@/lib/mock/contact-state';
import { resetProjectState } from '@/lib/mock/project-state';
import { resetMockLibraryState } from '@/lib/mock/library-state';
import { resetCoordinatorState } from '@/lib/mock/coordinator-state';

// Node 26 exposes `localStorage` only behind a flag; jsdom leaves it
// undefined. The outbox is production localStorage, so tests need a real
// Storage-shaped in-memory implementation.
if (typeof window !== 'undefined' && window.localStorage === undefined) {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    key(index: number) {
      return [...values.keys()][index] ?? null;
    },
    removeItem(key: string) {
      values.delete(key);
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
  };
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: storage,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage,
  });
}

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
});

beforeEach(() => {
  document.cookie = 'webots_csrf=test-csrf-token; path=/';
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
  resetNetworkState();
  resetContactState();
  resetProjectState();
  resetMockLibraryState();
  resetCoordinatorState();
  document.cookie = 'webots_csrf=; path=/; max-age=0';
  if (typeof window !== 'undefined' && window.localStorage !== undefined) {
    window.localStorage.clear();
  }
});

afterAll(() => {
  server.close();
});

if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

class ResizeObserverStub implements ResizeObserver {
  observe(): void {
    // jsdom does not implement layout observers.
  }

  unobserve(): void {
    // jsdom does not implement layout observers.
  }

  disconnect(): void {
    // jsdom does not implement layout observers.
  }
}

if (!('ResizeObserver' in globalThis)) {
  globalThis.ResizeObserver = ResizeObserverStub;
}

Element.prototype.scrollIntoView = vi.fn();
Element.prototype.hasPointerCapture = vi.fn(() => false);
Element.prototype.releasePointerCapture = vi.fn();
Element.prototype.setPointerCapture = vi.fn();
