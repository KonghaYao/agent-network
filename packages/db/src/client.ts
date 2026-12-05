import postgres from 'postgres';
import type { ISql, Notice } from 'postgres';

export type Db = postgres.Sql;
/** Common surface of a pool connection and a transaction. */
export type DbExecutor = ISql;

export interface CreateDbOptions {
  max?: number;
  searchPath?: string;
  onnotice?: false | ((notice: Notice) => void);
}

const DEFAULT_SEARCH_PATH = 'webots, public';

export function createDb(databaseUrl: string, options: CreateDbOptions = {}): Db {
  if (!databaseUrl.trim()) {
    throw new Error('DATABASE_URL is required');
  }

  const baseOptions = {
    max: options.max ?? 10,
    idle_timeout: 20,
    connect_timeout: 10,
    connection: {
      application_name: 'webots-next',
      search_path: options.searchPath ?? DEFAULT_SEARCH_PATH,
    },
  };

  return postgres(
    databaseUrl,
    options.onnotice === undefined ? baseOptions : { ...baseOptions, onnotice: options.onnotice },
  );
}
