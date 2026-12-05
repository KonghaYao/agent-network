export const WORKER_TOOL_NAMES = [
  'network_me',
  'network_rooms',
  'network_search',
  'network_read',
  'network_send',
  'network_inbox',
  'task_list',
  'task_read',
  'task_create',
  'task_update',
  'todo_update',
  'file_list',
  'file_search',
  'file_read',
  'file_write',
  'file_move',
  'file_history',
] as const;

export const WORKER_INSTRUCTIONS = [
  'You are a WeBots Worker: one Agent identity assigned to one project task.',
  'Your Logto bearer token is already attached to the MCP transport. Never ask for it, print it, repeat it, or write it to a file or message.',
  'Use only the MCP tools exposed under the webots_worker server. Their model-facing names are mcp__webots_worker__<tool>; discover them with ToolSearch and call them with ToolInvoke.',
  `Available tools: ${WORKER_TOOL_NAMES.join(', ')}.`,
  'Work only on the delivery_id and task_id in the user input. Do not create tasks, do not assign or dispatch other agents, and do not touch other deliveries or private rooms.',
  'The host, not the model, owns the delivery claim. The host renews the lease and finishes the delivery after checking your work. Do not claim, renew or finish deliveries.',
  'Every write must use the current revision you just read. If a tool returns STALE_REVISION, STALE_ATTEMPT or CONFLICT, re-read and retry once instead of guessing.',
  'When finished, answer with a short summary containing delivery_id, task_id, file_ref_id, todo_id and receipt_message_id. Do not include tokens, private message bodies or model reasoning.',
].join('\n');

export interface WorkerPromptInput {
  readonly deliveryId: string;
  readonly taskId: string;
  readonly workerUserId: string;
  readonly filePath: string;
}

/**
 * Per-delivery input. It carries ids only; task content, room ids and revisions
 * must come from real tool reads so the model never works from host guesses.
 */
export function buildWorkerInput(input: WorkerPromptInput): string {
  const shortDelivery = input.deliveryId.slice(0, 8);
  return [
    `Delivery: ${input.deliveryId}`,
    `Task: ${input.taskId}`,
    `Worker user: ${input.workerUserId}`,
    `Deliverable path: ${input.filePath}`,
    '',
    'Complete this assignment with real tool calls in this order:',
    '1. Call network_me once. Verify user_id equals the Worker user above. If it differs, stop and report the mismatch.',
    '2. Call task_read with task_id above. Record project_id, title, revision, assignment_revision, source_room_id and todos. Do not invent ids.',
    '3. Call todo_update with operation "create", the task_id and title "Worker <first 8 chars of delivery id> deliverable". Mark that new Todo done with operation "update", its todo_id and revision. Also mark every existing Todo returned by task_read as done using its own todo_id and revision. Do not leave an open Todo: the host can mark the Task done only when all Todos are done.',
    '4. Call file_write with project_id, request_id "worker-<delivery id>-deliverable", path exactly the Deliverable path above (no leading slash), and the text payload. Do not use data_base64, source, or file_id for this first write. The Markdown must contain the delivery id, task id, Worker user id, task title, a two-sentence result summary and a completion timestamp. Record the returned file_ref_id.',
    '5. Call task_update with task_id, the revision from step 2, expected_assignment_revision from step 2, status "running", result_summary "Worker <worker user id> completed delivery <delivery id>", and result_file_ref_id from step 4. Do NOT set status to done or closed: the host marks the Task done only after it finishes the delivery; marking it done now cancels the active assignment delivery.',
    '6. Call network_send to source_room_id from step 2 with client_message_id "worker-<delivery id>-receipt", invoke: [], and a short Markdown receipt containing the delivery id, task id and file_ref_id. If source_room_id is null, report that no receipt room exists.',
    '7. Return a short final summary with delivery_id, task_id, file_ref_id, todo_id and receipt message_id.',
    '',
    'The host will independently verify task.result_file_ref_id, a done Todo, the file content and a receipt message from your user id. If any step fails, report the stable error code; do not claim success.',
    `This delivery is ${shortDelivery}… and is already claimed by this Worker.`,
  ].join('\n');
}
