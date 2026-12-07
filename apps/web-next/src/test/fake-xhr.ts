import { vi } from 'vitest';

/** Minimal XMLHttpRequest double for upload progress/abort tests. */
export class FakeXhr {
  static instances: FakeXhr[] = [];

  status = 0;
  responseText = '';
  body: string | null = null;
  url = '';
  withCredentials = false;
  upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;

  open(_method: string, url: string): void {
    this.url = url;
  }

  setRequestHeader(): void {
    // Tests assert payload/progress, not header plumbing.
  }

  send(body: string): void {
    this.body = body;
    FakeXhr.instances.push(this);
  }

  abort(): void {
    this.onabort?.();
  }

  progress(loaded: number, total: number): void {
    this.upload.onprogress?.({
      lengthComputable: true,
      loaded,
      total,
    } as ProgressEvent);
  }

  failNetwork(): void {
    this.onerror?.();
  }

  respond(status: number, body: unknown): void {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

export function installFakeXhr(): void {
  FakeXhr.instances = [];
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
}
