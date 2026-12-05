import type { Db } from '@webots/db';
import { ActivityService } from './activity-service.ts';
import { QueryService } from './query-service.ts';
import { TaskService } from './task-service.ts';
import { TodoService } from './todo-service.ts';

export class BoardService {
  readonly tasks: TaskService;
  readonly todos: TodoService;
  readonly queries: QueryService;
  readonly activity: ActivityService;

  constructor(db: Db) {
    this.tasks = new TaskService(db);
    this.todos = new TodoService(db);
    this.queries = new QueryService(db);
    this.activity = new ActivityService(db);
  }
}

export function createBoardService(db: Db): BoardService {
  return new BoardService(db);
}
