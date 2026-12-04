import { systemClock, type Clock } from './clock.ts';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Only primitives are allowed so logs stay parseable and cannot hide payloads. */
export type LogValue = string | number | boolean | null;

export type LogFields = Readonly<Record<string, LogValue>>;

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  child(bindings: LogFields): Logger;
}

export interface LoggerOptions {
  readonly service: string;
  readonly clock?: Clock;
  readonly sink?: (line: string) => void;
  readonly minimumLevel?: LogLevel;
  readonly bindings?: LogFields;
}

const LEVEL_ORDER: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export function createLogger(options: LoggerOptions): Logger {
  const clock = options.clock ?? systemClock;
  const sink = options.sink ?? ((line: string) => console.log(line));
  const minimum = LEVEL_ORDER[options.minimumLevel ?? 'info'];
  const bindings = options.bindings ?? {};

  const write = (level: LogLevel, event: string, fields?: LogFields): void => {
    if (LEVEL_ORDER[level] < minimum) return;
    // Reserved keys are written last so caller fields cannot spoof level/service.
    sink(
      JSON.stringify({
        ...bindings,
        ...fields,
        ts: clock.now().toISOString(),
        level,
        service: options.service,
        event,
      }),
    );
  };

  return {
    debug: (event, fields) => write('debug', event, fields),
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
    child: (childBindings) =>
      createLogger({ ...options, bindings: { ...bindings, ...childBindings } }),
  };
}
