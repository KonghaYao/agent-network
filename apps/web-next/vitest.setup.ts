import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { server } from '@/lib/mock/server';
import { resetNetworkState } from '@/lib/mock/network-state';
import { resetContactState } from '@/lib/mock/contact-state';
import { resetProjectState } from '@/lib/mock/project-state';
import { resetMockLibraryState } from '@/lib/mock/library-state';
import { resetCoordinatorState } from '@/lib/mock/coordinator-state';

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
