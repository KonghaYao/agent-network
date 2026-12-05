/**
 * Drives the real built Web UI over the Chrome DevTools Protocol against the
 * isolated app. Measures first paint payload, DOM size, older paging, room
 * switching, horizontal overflow and offline/reconnect catch-up.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const APP = process.env.M205_APP_URL ?? 'http://127.0.0.1:18090';
const OUT = process.env.M205_OUT ?? 'evidence/m2-05';
const SESSION = process.env.M205_SESSION_ID ?? '';
const CSRF = process.env.M205_CSRF ?? 'm205-csrf-token';
const GROUP_ROOM = process.env.M205_GROUP_ROOM ?? '';
const DIRECT_ROOM = process.env.M205_DIRECT_ROOM ?? '';
const CDP_PORT = Number(process.env.M205_CDP_PORT ?? '9223');
const CHROME =
  process.env.M205_CHROME ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

type Pending = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

class Cdp {
  readonly #socket: WebSocket;
  #nextId = 1;
  readonly #pending = new Map<number, Pending>();
  readonly #events = new Map<string, ((params: Record<string, unknown>) => void)[]>();
  readonly #logs: string[] = [];

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener('message', (event: MessageEvent) => {
      const text = typeof event.data === 'string' ? event.data : '';
      if (text === '') return;
      const message = JSON.parse(text) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: Record<string, unknown>;
        error?: { message?: string };
      };
      if (message.id !== undefined) {
        const pending = this.#pending.get(message.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.#pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message ?? 'CDP error'));
        else pending.resolve(message.result ?? {});
        return;
      }
      if (message.method === 'Runtime.consoleAPICalled') {
        const args = message.params?.args as { value?: unknown }[] | undefined;
        this.#logs.push(args?.map((arg) => String(arg.value ?? '')).join(' ') ?? '');
      }
      for (const listener of this.#events.get(message.method ?? '') ?? []) {
        listener(message.params ?? {});
      }
    });
  }

  static async connect(url: string): Promise<Cdp> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('CDP socket failed')), {
        once: true,
      });
    });
    return new Cdp(socket);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`CDP ${method} timed out`));
      }, 30_000);
      this.#pending.set(id, { resolve, reject, timer });
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method: string, listener: (params: Record<string, unknown>) => void): void {
    const list = this.#events.get(method) ?? [];
    list.push(listener);
    this.#events.set(method, list);
  }

  logs(): readonly string[] {
    return this.#logs;
  }

  close(): void {
    this.#socket.close();
  }
}

interface Metrics {
  readonly path: string;
  readonly title: string;
  readonly rows: number;
  readonly domNodes: number;
  readonly ids: string[];
  readonly duplicateIds: number;
  readonly scrollHeight: number;
  readonly scrollTop: number;
  readonly scrollClientHeight: number;
  readonly scrollClientWidth: number;
  readonly scrollScrollWidth: number;
  readonly docScrollWidth: number;
  readonly docClientWidth: number;
  readonly bodyTextChars: number;
  readonly maxBubbleWidth: number;
  readonly connection: string;
  readonly syncNotice: string | null;
  readonly banner: string | null;
  readonly error: string | null;
  readonly loading: boolean;
  readonly loadOlderVisible: boolean;
  readonly firstMessageChars: number;
  readonly lastMessageChars: number;
}

const METRICS_EXPRESSION = `(() => {
  const scroll = document.querySelector('[data-testid="message-scroll"]');
  const rows = [...document.querySelectorAll('.message-row')];
  const ids = rows.map((row) => row.id);
  const bubbles = [...document.querySelectorAll('.bubble')];
  const bubbleWidths = bubbles.map((bubble) => bubble.getBoundingClientRect().width);
  return {
    path: location.pathname,
    title: document.title,
    rows: rows.length,
    domNodes: document.querySelectorAll('*').length,
    ids,
    duplicateIds: ids.length - new Set(ids).size,
    scrollHeight: scroll?.scrollHeight ?? 0,
    scrollTop: scroll?.scrollTop ?? 0,
    scrollClientHeight: scroll?.clientHeight ?? 0,
    scrollClientWidth: scroll?.clientWidth ?? 0,
    scrollScrollWidth: scroll?.scrollWidth ?? 0,
    docScrollWidth: document.documentElement.scrollWidth,
    docClientWidth: document.documentElement.clientWidth,
    bodyTextChars: document.body.innerText.length,
    maxBubbleWidth: bubbleWidths.length === 0 ? 0 : Math.max(...bubbleWidths),
    connection: document.querySelector('[data-testid="connection-status"]')?.textContent ?? '',
    syncNotice: document.querySelector('.sync-banner')?.textContent ?? null,
    banner: document.querySelector('.connection-banner')?.textContent ?? null,
    error: document.querySelector('[role="alert"]')?.textContent ?? null,
    loading: document.querySelector('.loading-messages') !== null,
    loadOlderVisible: document.querySelector('.load-older button') !== null,
    firstMessageChars: rows[0]?.innerText.length ?? 0,
    lastMessageChars: rows[rows.length - 1]?.innerText.length ?? 0,
  };
})()`;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  if (!SESSION) throw new Error('M205_SESSION_ID is required');
  if (!GROUP_ROOM || !DIRECT_ROOM) throw new Error('room ids are required');

  const profile = await mkdtemp(join(tmpdir(), 'm205-chrome-'));
  const chrome = Bun.spawn(
    [
      CHROME,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      `--remote-debugging-port=${String(CDP_PORT)}`,
      `--user-data-dir=${profile}`,
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  );

  let cdp: Cdp | undefined;
  try {
    let target: { webSocketDebuggerUrl?: string } | undefined;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      try {
        const response = await fetch(`http://127.0.0.1:${String(CDP_PORT)}/json/list`);
        const list = (await response.json()) as {
          type?: string;
          webSocketDebuggerUrl?: string;
        }[];
        target = list.find((entry) => entry.type === 'page');
        if (target?.webSocketDebuggerUrl !== undefined) break;
      } catch {
        // Chrome is still starting.
      }
      await sleep(250);
    }
    if (target?.webSocketDebuggerUrl === undefined) {
      throw new Error('Chrome CDP target did not start');
    }
    cdp = await Cdp.connect(target.webSocketDebuggerUrl);
    const client = cdp;
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('Network.enable');
    await client.send('Log.enable');
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await client.send('Network.setCookie', {
      name: 'webots_session',
      value: SESSION,
      url: APP,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    });
    await client.send('Network.setCookie', {
      name: 'webots_csrf',
      value: CSRF,
      url: APP,
      path: '/',
      httpOnly: false,
      sameSite: 'Lax',
    });

    async function evaluate<T>(expression: string): Promise<T> {
      const result = await client.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      });
      if (result.exceptionDetails !== undefined) {
        throw new Error(`evaluate failed: ${JSON.stringify(result.exceptionDetails)}`);
      }
      const remote = result.result as { value?: T } | undefined;
      return remote?.value as T;
    }

    async function waitFor(expression: string, timeoutMs: number): Promise<number> {
      const started = performance.now();
      while (performance.now() - started < timeoutMs) {
        if (await evaluate<boolean>(`Boolean(${expression})`)) {
          return performance.now() - started;
        }
        await sleep(100);
      }
      throw new Error(`timed out waiting for ${expression}`);
    }

    async function metrics(): Promise<Metrics> {
      return evaluate<Metrics>(METRICS_EXPRESSION);
    }

    async function navigate(roomId: string): Promise<number> {
      const loaded = new Promise<void>((resolve) => {
        client.on('Page.loadEventFired', () => resolve());
      });
      await client.send('Page.navigate', { url: `${APP}/messages/${roomId}` });
      await Promise.race([loaded, sleep(10_000)]);
      return waitFor(`document.querySelectorAll('.message-row').length > 0`, 15_000);
    }

    async function screenshot(name: string): Promise<void> {
      const result = await client.send('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
      });
      const data = result.data;
      if (typeof data !== 'string') throw new Error('screenshot data missing');
      await writeFile(`${OUT}/screenshots/${name}.png`, Buffer.from(data, 'base64'));
    }

    const result: Record<string, unknown> = {
      measuredAt: new Date().toISOString(),
      app: APP,
      viewport: { width: 1440, height: 900 },
    };

    // First screen.
    const firstLoadMs = await navigate(GROUP_ROOM);
    const first = await metrics();
    const resources = await evaluate<
      { path: string; duration: number; transferSize: number; startTime: number }[]
    >(`performance.getEntriesByType('resource')
      .filter((entry) => entry.name.includes('/api/network/'))
      .map((entry) => {
        const url = new URL(entry.name);
        return {
          path: url.pathname + url.search,
          duration: Math.round(entry.duration * 10) / 10,
          transferSize: entry.transferSize,
          startTime: Math.round(entry.startTime),
        };
      })`);
    const paints = await evaluate<{ name: string; startTime: number }[]>(
      `performance.getEntriesByType('paint').map((entry) => ({ name: entry.name, startTime: Math.round(entry.startTime) }))`,
    );
    result.firstScreen = {
      loadToFirstRowMs: Math.round(firstLoadMs),
      metrics: first,
      paints,
      apiResources: resources,
      horizontalOverflow:
        first.docScrollWidth > first.docClientWidth ||
        first.scrollScrollWidth > first.scrollClientWidth,
    };
    await screenshot('01-first-screen-1440');

    // Older pagination: five explicit page loads.
    const olderSteps: Record<string, unknown>[] = [];
    let previous = first;
    for (let index = 1; index <= 5; index += 1) {
      await waitFor(
        `(() => {
          const button = document.querySelector('.load-older button');
          return button !== null && !button.disabled;
        })()`,
        5_000,
      );
      const clickStarted = performance.now();
      await evaluate(`document.querySelector('.load-older button').click(); true`);
      await waitFor(
        `document.querySelectorAll('.message-row').length > ${String(previous.rows)}`,
        10_000,
      );
      const next = await metrics();
      olderSteps.push({
        step: index,
        ms: Math.round((performance.now() - clickStarted) * 10) / 10,
        rowsAdded: next.rows - previous.rows,
        rows: next.rows,
        domNodes: next.domNodes,
        scrollHeight: next.scrollHeight,
        scrollTop: next.scrollTop,
        scrollAnchorKept: next.scrollTop >= previous.scrollTop,
        duplicates: next.duplicateIds,
      });
      previous = next;
    }
    await evaluate(
      `(() => { const scroll = document.querySelector('[data-testid="message-scroll"]'); if (scroll) scroll.scrollTop = 0; return true; })()`,
    );
    await screenshot('02-older-pages-1440');
    result.olderPages = {
      steps: olderSteps,
      finalMetrics: previous,
      horizontalOverflow:
        previous.docScrollWidth > previous.docClientWidth ||
        previous.scrollScrollWidth > previous.scrollClientWidth,
    };

    // Switch to the direct room (long message) and back to the group.
    const directLoadMs = await navigate(DIRECT_ROOM);
    const direct = await metrics();
    const directLongest = await evaluate<{ chars: number; width: number }>(
      `(() => {
        const bodies = [...document.querySelectorAll('.message-body')];
        const widest = bodies.map((body) => ({ chars: body.innerText.length, width: body.getBoundingClientRect().width }))
          .sort((left, right) => right.chars - left.chars)[0];
        return widest ?? { chars: 0, width: 0 };
      })()`,
    );
    await screenshot('03-direct-long-message-1440');
    const backLoadMs = await navigate(GROUP_ROOM);
    const back = await metrics();
    result.roomSwitch = {
      direct: {
        loadToFirstRowMs: Math.round(directLoadMs),
        rows: direct.rows,
        domNodes: direct.domNodes,
        longestBodyChars: directLongest.chars,
        longestBodyWidth: Math.round(directLongest.width),
        horizontalOverflow:
          direct.docScrollWidth > direct.docClientWidth ||
          direct.scrollScrollWidth > direct.scrollClientWidth,
      },
      backToGroup: {
        loadToFirstRowMs: Math.round(backLoadMs),
        rows: back.rows,
        duplicateIds: back.duplicateIds,
        horizontalOverflow:
          back.docScrollWidth > back.docClientWidth ||
          back.scrollScrollWidth > back.scrollClientWidth,
      },
    };

    // Offline, write on the server, then reconnect and let the poll catch up.
    const beforeOffline = await metrics();
    const offlineMessage = `断线期间合成消息 ${String(Date.now())}`;
    await client.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
      connectionType: 'none',
    });
    await sleep(4_500);
    const offline = await metrics();

    const cookies = await client.send('Network.getCookies', { urls: [APP] });
    const cookieList = (cookies.cookies ?? []) as { name: string; value: string }[];
    const csrfCookie = cookieList.find((cookie) => cookie.name === 'webots_csrf')?.value ?? CSRF;
    const postStarted = performance.now();
    const postResponse = await fetch(`${APP}/api/network/rooms/${GROUP_ROOM}/messages`, {
      method: 'POST',
      headers: {
        cookie: `webots_session=${SESSION}; webots_csrf=${csrfCookie}`,
        'content-type': 'application/json',
        'x-csrf-token': csrfCookie,
        origin: APP,
      },
      body: JSON.stringify({
        clientMessageId: `offline-${String(Date.now())}`,
        body: offlineMessage,
        bodyFormat: 'text',
      }),
    });
    const postBody = (await postResponse.json().catch(() => null)) as
      | { message?: { roomSeq?: string } }
      | null;
    if (!postResponse.ok) {
      throw new Error(`offline write failed: ${String(postResponse.status)}`);
    }

    await client.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
      connectionType: 'wifi',
    });
    await evaluate(`window.dispatchEvent(new Event('online')); true`);
    const recoverStarted = performance.now();
    await waitFor(`document.body.innerText.includes(${JSON.stringify(offlineMessage)})`, 15_000);
    const recovered = await metrics();
    const recoverMs = performance.now() - recoverStarted;
    await screenshot('04-reconnected-1440');
    result.reconnect = {
      beforeRows: beforeOffline.rows,
      offlineRows: offline.rows,
      offlineConnection: offline.connection,
      offlineBanner: offline.banner,
      serverWriteMs: Math.round((performance.now() - postStarted) * 10) / 10,
      serverWrittenSeq: postBody?.message?.roomSeq ?? null,
      recoveredRows: recovered.rows,
      recoveredConnection: recovered.connection,
      recoveredNotice: recovered.syncNotice,
      catchUpMs: Math.round(recoverMs),
      newMessageVisible: true,
      duplicates: recovered.duplicateIds,
    };

    // Narrow viewport: single-column layout and no horizontal overflow.
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
    const mobileLoadMs = await navigate(GROUP_ROOM);
    const mobile = await metrics();
    await screenshot('05-mobile-390');
    result.mobile = {
      loadToFirstRowMs: Math.round(mobileLoadMs),
      viewport: { width: 390, height: 844 },
      rows: mobile.rows,
      domNodes: mobile.domNodes,
      docScrollWidth: mobile.docScrollWidth,
      docClientWidth: mobile.docClientWidth,
      horizontalOverflow: mobile.docScrollWidth > mobile.docClientWidth,
      roomColumnVisible:
        (await evaluate<boolean>(
          `(() => { const column = document.querySelector('.room-column'); return column !== null && getComputedStyle(column).display !== 'none'; })()`,
        )),
    };

    result.consoleErrors = cdp.logs().filter((line) => /error|failed/i.test(line)).slice(0, 20);
    await writeFile(`${OUT}/browser-results.json`, `${JSON.stringify(result, null, 2)}\n`);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    cdp?.close();
    chrome.kill();
    await rm(profile, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
