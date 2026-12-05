import type { Db } from '@webots/db';
import { ActivityService } from './activity-service.ts';
import type { TaskAssignmentPort, TaskFileRefPort } from './ports.ts';
import { QueryService } from './query-service.ts';
import { TaskService } from './task-service.ts';
import { TodoService } from './todo-service.ts';

export interface BoardServiceOptions {
  /** Network-backed task dispatch; omitted leaves Task writes without deliveries. */
  readonly assignments?: TaskAssignmentPort | null;
  /** Files-backed validation for `result_file_ref_id`. */
  readonly fileRefs?: TaskFileRefPort | null;
}

export class BoardService {
  readonly tasks: TaskService;
  readonly todos: TodoService;
  readonly queries: QueryService;
  readonly activity: ActivityService;

  constructor(db: Db, options: BoardServiceOptions = {}) {
    this.tasks = new TaskService(db, options);
    this.todos = new TodoService(db);
    this.queries = new QueryService(db);
    this.activity = new ActivityService(db);
  }
}

export function createBoardService(db: Db, options: BoardServiceOptions = {}): BoardService {
  return new BoardService(db, options);
}
