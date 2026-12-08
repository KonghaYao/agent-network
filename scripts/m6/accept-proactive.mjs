#!/usr/bin/env bun
/**
 * M6-24 real acceptance: create/move a Board task without sending any message,
 * wait for the Coordinator's proactive run, then prove Board/task changes and
 * that the Coordinator posted nothing to a group or direct room.
 *
 * Requires the SSH tunnel on 18443/18444 and M6_HUMAN_M6_JIA_PASSWORD in env.
 * Never prints the password or session cookies.
 */
import { mkdirSync, writeFileSync } from "node:fs";

const ORG = "01j6jo4yvept";
const PROJECT_NAME = process.env.M6_PROJECT_NAME ?? "Dogfood 核心流程 104209";
const APP = (
  process.env.M6_PUBLIC_APP ?? "https://tmp-1.peri-code.dev"
).replace(/\/+$/u, "");
const AUTH = (
  process.env.M6_PUBLIC_AUTH ?? "https://auth.peri-code.dev"
).replace(/\/+$/u, "");
const password = process.env.M6_HUMAN_M6_JIA_PASSWORD;
if (password === undefined || password.length === 0) {
  throw new Error("M6_HUMAN_M6_JIA_PASSWORD is required");
}

const cookieJar = new Map();
function cookieHeader(origin) {
  const jar = cookieJar.get(origin);
  if (jar === undefined) return "";
  return [...jar].map(([key, value]) => `${key}=${value}`).join("; ");
}

async function request(method, target, options = {}) {
  const url = new URL(target, `${APP}/`);
  const payload =
    options.body === undefined
      ? undefined
      : typeof options.body === "string"
        ? options.body
        : JSON.stringify(options.body);
  const headers = {
    accept: "application/json",
    ...(cookieHeader(url.origin) === ""
      ? {}
      : { cookie: cookieHeader(url.origin) }),
    ...(payload === undefined
      ? {}
      : {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(payload)),
        }),
    ...(options.headers ?? {}),
  };
  const response = await fetch(url, {
    method,
    headers,
    body: payload,
    redirect: "manual",
  });
  const setCookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [...response.headers.entries()]
          .filter(([name]) => name.toLowerCase() === "set-cookie")
          .map(([, value]) => value);
  if (setCookies.length > 0) {
    const jar = cookieJar.get(url.origin) ?? new Map();
    for (const raw of setCookies) {
      const [pair] = raw.split(";");
      const index = pair.indexOf("=");
      if (index < 0) continue;
      const key = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (value === "") jar.delete(key);
      else jar.set(key, value);
    }
    cookieJar.set(url.origin, jar);
  }
  const text = await response.text();
  let json = null;
  try {
    json = text.length === 0 ? null : JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, headers: response.headers, text, json };
}

async function loginHuman({ username, password: secret, organizationId }) {
  const start = await request("GET", `${APP}/auth/login`, {
    headers: { accept: "text/html" },
  });
  if (start.status !== 302)
    throw new Error(`BFF login start failed: ${start.status}`);
  let next = new URL(start.headers.get("location"), `${APP}/`);

  const authorize = await request("GET", next, {
    headers: { accept: "text/html" },
  });
  if (authorize.status !== 302 && authorize.status !== 303) {
    throw new Error(`Logto authorize failed: ${authorize.status}`);
  }
  next = new URL(authorize.headers.get("location"), `${AUTH}/`);

  const init = await request("PUT", `${AUTH}/api/experience`, {
    body: { interactionEvent: "SignIn" },
  });
  if (init.status !== 204)
    throw new Error(`Logto SignIn init failed: ${init.status}`);
  const verification = await request(
    "POST",
    `${AUTH}/api/experience/verification/password`,
    {
      body: {
        identifier: { type: "username", value: username },
        password: secret,
      },
    },
  );
  if (
    verification.status !== 200 ||
    typeof verification.json?.verificationId !== "string"
  ) {
    throw new Error(
      `Logto password verification failed: ${verification.status}`,
    );
  }
  const identification = await request(
    "POST",
    `${AUTH}/api/experience/identification`,
    {
      body: { verificationId: verification.json.verificationId },
    },
  );
  if (identification.status !== 204 && identification.status !== 201) {
    throw new Error(`Logto identification failed: ${identification.status}`);
  }
  const submit = await request("POST", `${AUTH}/api/experience/submit`, {
    body: {},
  });
  if (submit.status !== 200 || typeof submit.json?.redirectTo !== "string") {
    throw new Error(`Logto interaction submit failed: ${submit.status}`);
  }

  next = new URL(submit.json.redirectTo, `${APP}/`);
  for (let step = 0; step < 8; step += 1) {
    if (
      new URL(next).origin === new URL(APP).origin &&
      next.pathname === "/auth/callback"
    ) {
      const callback = await request("GET", next, {
        headers: { accept: "text/html" },
      });
      if (callback.status !== 302)
        throw new Error(`BFF callback failed: ${callback.status}`);
      const after = new URL(callback.headers.get("location"), `${APP}/`);
      if (after.searchParams.get("auth_error") !== null) {
        throw new Error("BFF login rejected");
      }
      break;
    }
    if (next.pathname === "/consent") {
      const consent = await request("POST", `${AUTH}/api/interaction/consent`, {
        body: {
          organizationIds: organizationId === undefined ? [] : [organizationId],
        },
      });
      if (
        consent.status !== 200 ||
        typeof consent.json?.redirectTo !== "string"
      ) {
        throw new Error(`Logto consent failed: ${consent.status}`);
      }
      next = new URL(consent.json.redirectTo, `${APP}/`);
      continue;
    }
    if (next.pathname.startsWith("/oidc/auth/")) {
      const follow = await request("GET", next, {
        headers: { accept: "text/html" },
      });
      const location = follow.headers.get("location");
      if (location === null) {
        throw new Error(`Logto interaction redirect missing: ${follow.status}`);
      }
      next = new URL(location, `${AUTH}/`);
      continue;
    }
    throw new Error(
      `Unexpected login redirect: ${next.origin}${next.pathname}`,
    );
  }
  const appCookies = cookieJar.get(new URL(APP).origin);
  if (appCookies?.has("webots_session") !== true)
    throw new Error("BFF session cookie missing");
  return {
    async api(method, path, body) {
      const csrf = appCookies.get("webots_csrf");
      const headers = {};
      if (csrf !== undefined)
        headers["x-csrf-token"] = decodeURIComponent(csrf);
      return request(method, `${APP}${path}`, {
        body,
        headers,
      });
    },
  };
}

const session = await loginHuman({
  username: "m6_jia",
  password,
  organizationId: ORG,
});

function bffApi(session, method, path, body) {
  return session.api(method, path, body);
}

function must(response, label) {
  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      `${label} failed: ${String(response.status)} ${response.text.slice(0, 300)}`,
    );
  }
  return response.json;
}

const projects = must(
  await bffApi(session, "GET", "/api/projects"),
  "list projects",
).projects;
const project = projects.find((row) => row.name === PROJECT_NAME);
if (project === undefined)
  throw new Error(`project not found: ${PROJECT_NAME}`);
const projectId = project.id;
const detail = must(
  await bffApi(
    session,
    "GET",
    `/api/projects/${encodeURIComponent(projectId)}`,
  ),
  "project detail",
);

let snapshot = must(
  await bffApi(
    session,
    "GET",
    `/api/projects/${encodeURIComponent(projectId)}/coordinator`,
  ),
  "coordinator snapshot",
);
if (snapshot.binding === null || snapshot.binding.status !== "active") {
  must(
    await bffApi(
      session,
      "POST",
      `/api/projects/${encodeURIComponent(projectId)}/coordinator`,
      {},
    ),
    "enable coordinator",
  );
  snapshot = must(
    await bffApi(
      session,
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/coordinator`,
    ),
    "coordinator snapshot after enable",
  );
}
if (snapshot.binding.proactiveEnabled !== true) {
  must(
    await bffApi(
      session,
      "PATCH",
      `/api/projects/${encodeURIComponent(projectId)}/coordinator/proactive`,
      { enabled: true },
    ),
    "enable proactive",
  );
}

const binding = snapshot.binding;
const start = new Date().toISOString();
const beforeTasks = must(
  await bffApi(
    session,
    "GET",
    `/api/projects/${encodeURIComponent(projectId)}/tasks?limit=200`,
  ),
  "list tasks",
).tasks;
const beforeRuns = new Set(snapshot.runs.map((run) => run.id));

const yi = detail.members.find((member) => member.displayName === "乙");
if (yi === undefined) throw new Error("project member 乙 (m6_yi) not found");
const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
const requestId = `proactive-accept-${stamp}`.slice(0, 64);
const created = must(
  await bffApi(
    session,
    "POST",
    `/api/projects/${encodeURIComponent(projectId)}/tasks`,
    {
      requestId,
      title: `自动整理验证：回滚检查 ${stamp}`,
      description: `负责人：乙（display name 乙，用户 ${yi.userId}，账号 m6_yi）：请补充上线回滚检查步骤。这个任务由验收脚本创建，不要在群聊回复。`,
    },
  ),
  "create task",
).task;
const moved = must(
  await bffApi(
    session,
    "PATCH",
    `/api/tasks/${encodeURIComponent(created.id)}`,
    {
      revision: created.revision,
      status: "running",
    },
  ),
  "move task",
).task;

const deadline = Date.now() + 120_000;
let proactiveRun = null;
while (Date.now() < deadline) {
  await Bun.sleep(5_000);
  snapshot = must(
    await bffApi(
      session,
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/coordinator`,
    ),
    "poll coordinator snapshot",
  );
  proactiveRun =
    snapshot.runs.find(
      (run) =>
        run.sourceKind === "proactive" &&
        !beforeRuns.has(run.id) &&
        Date.parse(run.createdAt) >= Date.parse(start),
    ) ?? null;
  if (
    proactiveRun !== null &&
    ["succeeded", "failed", "cancelled"].includes(proactiveRun.status)
  ) {
    break;
  }
  if (proactiveRun !== null) {
    console.log(
      `proactive run ${proactiveRun.id} status=${proactiveRun.status}`,
    );
  } else {
    console.log("waiting for a proactive run...");
  }
}

const afterTasks = must(
  await bffApi(
    session,
    "GET",
    `/api/projects/${encodeURIComponent(projectId)}/tasks?limit=200`,
  ),
  "list tasks after",
).tasks;
const activity = must(
  await bffApi(
    session,
    "GET",
    `/api/projects/${encodeURIComponent(projectId)}/activity?limit=100`,
  ),
  "activity",
).activity;
const afterTask = afterTasks.find((task) => task.id === created.id) ?? null;

const roomIds = [
  binding.directRoomId,
  ...detail.rooms.map((room) => room.roomId),
];
const messagesByRoom = [];
for (const roomId of roomIds) {
  const page = must(
    await bffApi(
      session,
      "GET",
      `/api/network/rooms/${encodeURIComponent(roomId)}/messages?limit=50`,
    ),
    "room messages",
  );
  const messages = page.messages ?? [];
  messagesByRoom.push({
    roomId,
    coordinatorMessages: messages.filter(
      (message) =>
        message.senderUserId === binding.coordinatorUserId &&
        Date.parse(message.createdAt) >= Date.parse(start),
    ).length,
  });
}

// 1) No self-trigger loop: the Coordinator's own Board writes must not create
// another proactive run after the first one completes.
const afterRunAt = proactiveRun?.completedAt ?? new Date().toISOString();
await Bun.sleep(35_000);
snapshot = must(
  await bffApi(session, "GET", `/api/projects/${encodeURIComponent(projectId)}/coordinator`),
  "snapshot after loop window",
);
const selfTriggeredRuns = snapshot.runs.filter(
  (run) => run.sourceKind === "proactive" && Date.parse(run.createdAt) > Date.parse(afterRunAt),
);

// 2) Disabling the switch must stop further automatic runs even though task
// events keep arriving.
must(
  await bffApi(
    session,
    "PATCH",
    `/api/projects/${encodeURIComponent(projectId)}/coordinator/proactive`,
    { enabled: false },
  ),
  "disable proactive",
);
const disabledAt = new Date().toISOString();
const disabledTask = must(
  await bffApi(session, "POST", `/api/projects/${encodeURIComponent(projectId)}/tasks`, {
    requestId: `proactive-disabled-${stamp}`.slice(0, 64),
    title: `自动整理关闭验证 ${stamp}`,
    description: "关闭自动整理后，这个任务事件不应触发 Coordinator 运行。",
  }),
  "create task while disabled",
).task;
await Bun.sleep(32_000);
const disabledSnapshot = must(
  await bffApi(session, "GET", `/api/projects/${encodeURIComponent(projectId)}/coordinator`),
  "snapshot while disabled",
);
const disabledTriggeredRuns = disabledSnapshot.runs.filter(
  (run) => run.sourceKind === "proactive" && Date.parse(run.createdAt) > Date.parse(disabledAt),
);
must(
  await bffApi(
    session,
    "PATCH",
    `/api/projects/${encodeURIComponent(projectId)}/coordinator/proactive`,
    { enabled: true },
  ),
  "re-enable proactive",
);

const evidence = {
  projectId,
  projectName: project.name,
  bindingId: binding.id,
  coordinatorUserId: binding.coordinatorUserId,
  proactiveEnabled: snapshot.proactive?.enabled ?? binding.proactiveEnabled,
  start,
  createdTask: {
    id: created.id,
    title: created.title,
    revision: created.revision,
    status: created.status,
  },
  movedTask: { status: moved.status, revision: moved.revision },
  proactiveRun:
    proactiveRun === null
      ? null
      : {
          id: proactiveRun.id,
          sourceKind: proactiveRun.sourceKind,
          status: proactiveRun.status,
          requestKey: proactiveRun.requestKey,
          createdAt: proactiveRun.createdAt,
          completedAt: proactiveRun.completedAt,
          errorCode: proactiveRun.errorCode,
          result: proactiveRun.result,
        },
  proactiveStatus: snapshot.proactive,
  beforeTaskCount: beforeTasks.length,
  afterTaskCount: afterTasks.length,
  afterTask,
  coordinatorTasks: afterTasks.filter(
    (task) =>
      task.createdBy === binding.coordinatorUserId &&
      Date.parse(task.createdAt) >= Date.parse(start),
  ),
  activity: activity.filter(
    (row) => Date.parse(row.createdAt) >= Date.parse(start),
  ),
  messagesByRoom,
  noCoordinatorMessages: messagesByRoom.every(
    (row) => row.coordinatorMessages === 0,
  ),
  selfTriggeredRuns: selfTriggeredRuns.map((run) => ({
    id: run.id,
    createdAt: run.createdAt,
    status: run.status,
  })),
  noSelfTriggerLoop: selfTriggeredRuns.length === 0,
  disabledTaskId: disabledTask.id,
  disabledCheck: {
    enabled: disabledSnapshot.proactive?.enabled ?? null,
    pendingEvents: disabledSnapshot.proactive?.pendingEvents ?? null,
    triggeredRuns: disabledTriggeredRuns.map((run) => ({
      id: run.id,
      createdAt: run.createdAt,
      status: run.status,
    })),
  },
  disabledStopsRuns: disabledTriggeredRuns.length === 0,
};

const output = process.argv[2] ?? "evidence/m6/m6-24-proactive/acceptance.json";
mkdirSync(output.slice(0, output.lastIndexOf("/")), { recursive: true });
writeFileSync(output, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence, null, 2));

if (proactiveRun === null || proactiveRun.status !== "succeeded") {
  process.exitCode = 1;
}
if (!evidence.noCoordinatorMessages) {
  process.exitCode = 1;
}
if (!evidence.noSelfTriggerLoop) {
  process.exitCode = 1;
}
if (!evidence.disabledStopsRuns) {
  process.exitCode = 1;
}
if (evidence.coordinatorTasks.length === 0) {
  process.exitCode = 1;
}
