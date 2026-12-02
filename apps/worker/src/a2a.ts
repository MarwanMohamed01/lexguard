// POST /a2a: the A2A v1.0 JSON-RPC endpoint (M8, D71). Same API keys, upload quota, budgets and
// kill switch as /v1. The caller's free text is never read (T5): packages/a2a review-request.ts.
import {
  A2A_PROTOCOL_VERSION,
  A2AError,
  ListTasksParams,
  parseParams,
  parseRpcRequest,
  reviewRequest,
  RpcError,
  rpcFailure,
  rpcIdOf,
  rpcResult,
  SendMessageParams,
  TaskIdParams,
  type RpcId,
  type Task,
} from "@lexguard/a2a";
import { renderMarkdown, type Report } from "@lexguard/report";
import {
  cancelTask,
  countTasksSince,
  insertTask,
  listTasks,
  readTask,
  reconcileTasks,
  startWaitingTask,
  taskForMessage,
  type TaskRow,
} from "./a2a-tasks";
import type { AppDeps } from "./app";
import { getDocument } from "./documents";
import { checkScope } from "./review";
import { handleUpload, readExactly } from "./upload";

/** Larger files go through POST /v1/documents: JSON and base64 cost CPU per byte (D71). */
export const MAX_A2A_FILE_BYTES = 1024 * 1024;
/** Base64 of the largest file plus room for the plan and the message's other fields. */
export const MAX_A2A_BODY_BYTES = Math.ceil((MAX_A2A_FILE_BYTES * 4) / 3) + 64 * 1024;
export const DAILY_TASKS_PER_TENANT = 50;
/** SendMessage waits for the end by default (specification 3.1.1); we cap the wait (D71). */
export const MAX_WAIT_MS = 20_000;
export const POLL_MS = 2_000;

/** Refusals that are about transport or quota, answered as plain HTTP like /v1. */
class HttpRefusal extends Error {
  constructor(readonly response: Response) {
    super("refused");
  }
}

export interface A2AContext {
  env: Env;
  tenantId: string;
  deps: AppDeps;
  /** The upload quota check of /v1/documents (null = allowed). */
  uploadQuota: () => Promise<Response | null>;
}

const clock = (deps: AppDeps) => (deps.now ?? (() => new Date()))();

export async function handleA2A(request: Request, context: A2AContext): Promise<Response> {
  const declared = request.headers.get("Content-Length");
  if (declared === null || !/^\d+$/.test(declared))
    return Response.json({ error: "length_required" }, { status: 411 });
  if (Number(declared) > MAX_A2A_BODY_BYTES)
    return Response.json({ error: "body_too_large" }, { status: 413 });
  const bytes = await readExactly(request, Number(declared));
  if (bytes === null) return Response.json({ error: "length_mismatch" }, { status: 400 });

  let id: RpcId = null;
  try {
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
    } catch {
      throw new RpcError("ParseError");
    }
    id = rpcIdOf(body);
    const rpc = parseRpcRequest(body);
    // An empty version means 0.3 (specification 3.6.2), which we do not serve.
    if (request.headers.get("A2A-Version")?.trim() !== A2A_PROTOCOL_VERSION) {
      throw new A2AError(
        "VersionNotSupportedError",
        `send the header A2A-Version: ${A2A_PROTOCOL_VERSION}`,
      );
    }
    return Response.json(rpcResult(id, await dispatch(rpc.method, rpc.params, context)));
  } catch (error) {
    if (error instanceof HttpRefusal) return error.response;
    if (!(error instanceof A2AError) && !(error instanceof RpcError))
      console.error(`a2a failed: ${error instanceof Error ? error.name : "unknown"}`);
    return Response.json(rpcFailure(id, error));
  }
}

async function dispatch(method: string, params: unknown, context: A2AContext): Promise<unknown> {
  switch (method) {
    case "SendMessage":
      return { task: await sendMessage(params, context) };
    case "GetTask":
      return toTask(await ownTask(parseParams(TaskIdParams, params).id, context));
    case "CancelTask":
      return cancel(parseParams(TaskIdParams, params).id, context);
    case "ListTasks":
      return list(params, context);
    case "SendStreamingMessage":
    case "SubscribeToTask":
      throw new A2AError("UnsupportedOperationError", "streaming is not supported");
    case "CreateTaskPushNotificationConfig":
    case "GetTaskPushNotificationConfig":
    case "ListTaskPushNotificationConfigs":
    case "DeleteTaskPushNotificationConfig":
      throw new A2AError("PushNotificationNotSupportedError", "push is not supported");
    case "GetExtendedAgentCard":
      throw new A2AError("UnsupportedOperationError", "there is no extended agent card");
    default:
      throw new RpcError("MethodNotFoundError");
  }
}

async function sendMessage(params: unknown, context: A2AContext): Promise<Task> {
  const { env, tenantId, deps } = context;
  const { message, configuration } = parseParams(SendMessageParams, params);
  if (configuration?.taskPushNotificationConfig !== undefined)
    throw new A2AError("PushNotificationNotSupportedError", "push is not supported");
  if (message.taskId !== undefined) {
    // A task is one review: there is nothing to add to it. Unknown tasks say so first.
    await ownTask(message.taskId, context);
    throw new A2AError("UnsupportedOperationError", "a task takes no further messages");
  }
  const wait = configuration?.returnImmediately !== true;

  // A resent message (same messageId) gets its task back: no second upload, no second review.
  const earlier = await taskForMessage(env.DB, tenantId, message.messageId);
  if (earlier !== null) return settle(earlier, wait, context);

  const request = reviewRequest(message);
  const scope = checkScope(request.rules);
  if (!scope.ok) throw new RpcError("InvalidParamsError", `Invalid parameters: ${scope.error}`);
  if (deps.startReview === undefined)
    throw new HttpRefusal(Response.json({ error: "unavailable" }, { status: 503 }));

  const now = clock(deps);
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if ((await countTasksSince(env.DB, tenantId, midnight.toISOString())) >= DAILY_TASKS_PER_TENANT) {
    const retryAfter = Math.ceil((midnight.getTime() + 86_400_000 - now.getTime()) / 1000);
    throw new HttpRefusal(
      Response.json(
        { error: "daily_task_limit", limit: DAILY_TASKS_PER_TENANT },
        { status: 429, headers: { "Retry-After": String(retryAfter) } },
      ),
    );
  }

  const documentId =
    request.document.kind === "file"
      ? await upload(request.document.base64, context)
      : request.document.id;
  const document = await getDocument(env.DB, tenantId, documentId);
  if (document === null)
    throw new RpcError("InvalidParamsError", "Invalid parameters: unknown documentId");
  if (document.status === "failed" || document.indexStatus === "failed") {
    throw new RpcError(
      "InvalidParamsError",
      "Invalid parameters: this document could not be processed, upload it again",
    );
  }

  const id = crypto.randomUUID();
  await reconcileTasks(env.DB, tenantId, now); // a dead task must not block the document
  const created = await insertTask(
    env.DB,
    tenantId,
    {
      id,
      contextId: message.contextId ?? crypto.randomUUID(),
      messageId: message.messageId,
      documentId,
      scope: scope.scope,
    },
    now.toISOString(),
  );
  if (!created) {
    const twin = await taskForMessage(env.DB, tenantId, message.messageId);
    if (twin !== null) return settle(twin, wait, context);
    throw new A2AError("UnsupportedOperationError", "this document has an unfinished task");
  }
  return settle(id, wait, context); // the first read starts the review if the document is ready
}

/** Runs the file through POST /v1/documents' own checks, quota and conversion. */
async function upload(base64: string, context: A2AContext): Promise<string> {
  const refused = await context.uploadQuota();
  if (refused !== null) throw new HttpRefusal(refused);
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new RpcError("InvalidParamsError", "Invalid parameters: raw is not base64");
  }
  if (binary.length > MAX_A2A_FILE_BYTES)
    throw new RpcError(
      "InvalidParamsError",
      "Invalid parameters: file over 1 MB, use /v1/documents",
    );
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const response = await handleUpload(
    new Request("https://lexguard.internal/v1/documents", {
      method: "POST",
      // The caller's file name is free text (T5): a fixed one is stored instead.
      headers: { "Content-Length": String(bytes.length), "X-Filename": "a2a-document" },
      body: bytes,
    }),
    context.env,
    context.tenantId,
    context.deps,
  );
  const body: { error?: string; document?: { id: string } } = await response.json();
  if (response.ok && body.document !== undefined) return body.document.id;
  if (response.status === 415)
    throw new A2AError("ContentTypeNotSupportedError", "the document must be a PDF or DOCX");
  if (response.status >= 500) throw new HttpRefusal(Response.json(body, response));
  throw new RpcError("InvalidParamsError", `Invalid parameters: ${body.error ?? "document"}`);
}

/** The task now, or (waiting) once it ends or MAX_WAIT_MS passes. */
async function settle(id: string, wait: boolean, context: A2AContext): Promise<Task> {
  const sleep =
    context.deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  let row = await ownTask(id, context);
  for (let waited = 0; wait && waited < MAX_WAIT_MS && isActive(row); waited += POLL_MS) {
    await sleep(POLL_MS);
    row = await ownTask(id, context);
  }
  return toTask(row);
}

const isActive = (row: TaskRow) =>
  row.state === "TASK_STATE_SUBMITTED" || row.state === "TASK_STATE_WORKING";

/** Another tenant's task answers exactly like a missing one (T11, specification 3.3.2). */
async function ownTask(id: string, { env, tenantId, deps }: A2AContext): Promise<TaskRow> {
  await reconcileTasks(env.DB, tenantId, clock(deps));
  let row = await readTask(env.DB, tenantId, id);
  if (row === null) throw new A2AError("TaskNotFoundError", "no such task");
  // Ready to start but not started (another review held the document, or the indexing job's last
  // step was lost): this read starts it. A no-op in SQL while the document is not indexed.
  if (row.state === "TASK_STATE_SUBMITTED" && deps.startReview !== undefined) {
    const at = clock(deps).toISOString();
    if (await startWaitingTask(env.DB, tenantId, row.documentId, deps.startReview, at))
      row = (await readTask(env.DB, tenantId, id)) ?? row;
  }
  return row;
}

async function cancel(id: string, context: A2AContext): Promise<Task> {
  await ownTask(id, context);
  const done = await cancelTask(
    context.env.DB,
    context.tenantId,
    id,
    clock(context.deps).toISOString(),
  );
  if (!done) throw new A2AError("TaskNotCancelableError", "the task has already ended");
  return toTask(await ownTask(id, context));
}

const encodeToken = (row: TaskRow) => btoa(`${row.updatedAt}|${row.id}`);

function decodeToken(token: string) {
  if (token === "") return undefined;
  try {
    const match = /^([0-9TZ:.-]{20,30})\|([0-9a-f-]{36})$/.exec(atob(token));
    if (match?.[1] !== undefined && match[2] !== undefined)
      return { updatedAt: match[1], id: match[2] };
  } catch {
    // not base64: refused below
  }
  throw new RpcError("InvalidParamsError", "Invalid parameters: pageToken");
}

async function list(params: unknown, { env, tenantId, deps }: A2AContext) {
  const p = parseParams(ListTasksParams, params);
  const before = decodeToken(p.pageToken);
  await reconcileTasks(env.DB, tenantId, clock(deps));
  const page = await listTasks(env.DB, tenantId, {
    contextId: p.contextId,
    status: p.status,
    updatedAfter:
      p.statusTimestampAfter === undefined
        ? undefined
        : new Date(p.statusTimestampAfter).toISOString(),
    before,
    limit: p.pageSize,
    withReport: p.includeArtifacts,
  });
  const last = page.rows.at(-1);
  return {
    tasks: page.rows.map((row) => {
      const task = toTask(row);
      if (!p.includeArtifacts) delete task.artifacts;
      return task;
    }),
    nextPageToken: page.more && last !== undefined ? encodeToken(last) : "",
    pageSize: p.pageSize,
    totalSize: page.total,
  };
}

function toTask(row: TaskRow): Task {
  const report = row.report === null ? null : (JSON.parse(row.report) as Report);
  return {
    id: row.id,
    contextId: row.contextId,
    status: {
      state: row.state,
      timestamp: row.updatedAt,
      ...(row.error === null
        ? {}
        : {
            message: {
              messageId: `${row.id}-status`,
              role: "ROLE_AGENT" as const,
              parts: [{ text: row.error }],
              taskId: row.id,
              contextId: row.contextId,
            },
          }),
    },
    ...(report === null
      ? {}
      : {
          artifacts: [
            {
              artifactId: "report",
              name: "Lexguard review",
              parts: [
                { data: report, mediaType: "application/json" },
                { text: renderMarkdown(report), mediaType: "text/markdown" },
              ],
            },
          ],
        }),
    metadata: { documentId: row.documentId },
  };
}
