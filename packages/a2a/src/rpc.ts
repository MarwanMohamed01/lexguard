// JSON-RPC 2.0 envelope of the A2A JSONRPC binding (specification v1.0, section 9). Pure logic:
// the HTTP side and the storage are the Worker's.
import { z } from "zod";
import { A2A_ERROR_CODES, A2AError, type A2AErrorName } from "./lifecycle";
import { Message, TaskState } from "./schema";

/** Standard JSON-RPC errors (not A2A-specific: no ErrorInfo). */
export const RPC_ERRORS = {
  ParseError: { code: -32700, message: "Invalid JSON payload" },
  InvalidRequestError: { code: -32600, message: "Request payload validation error" },
  MethodNotFoundError: { code: -32601, message: "Method not found" },
  InvalidParamsError: { code: -32602, message: "Invalid parameters" },
  InternalError: { code: -32603, message: "Internal error" },
} as const;
export type RpcErrorName = keyof typeof RPC_ERRORS;

export class RpcError extends Error {
  readonly code: number;

  constructor(
    readonly errorName: RpcErrorName,
    message: string = RPC_ERRORS[errorName].message,
  ) {
    super(message);
    this.name = errorName;
    this.code = RPC_ERRORS[errorName].code;
  }
}

const RpcId = z.union([z.string().max(200), z.number(), z.null()]);
export type RpcId = z.infer<typeof RpcId>;

const RpcRequest = z.object({
  jsonrpc: z.literal("2.0"),
  id: RpcId,
  method: z.string().min(1).max(100),
  params: z.record(z.string(), z.unknown()).default({}),
});
export type RpcRequest = z.infer<typeof RpcRequest>;

/** The request's id when it is readable, so an error can still name it; null otherwise. */
export function rpcIdOf(body: unknown): RpcId {
  if (typeof body !== "object" || body === null || !("id" in body)) return null;
  const id = RpcId.safeParse(body.id);
  return id.success ? id.data : null;
}

export function parseRpcRequest(body: unknown): RpcRequest {
  const parsed = RpcRequest.safeParse(body);
  if (!parsed.success) throw new RpcError("InvalidRequestError");
  return parsed.data;
}

const historyLength = z.number().int().min(0).max(1_000).optional();
const Id = z.string().min(1).max(200);

export const SendMessageParams = z.object({
  message: Message,
  configuration: z
    .object({
      acceptedOutputModes: z.array(z.string().max(255)).max(20).optional(),
      taskPushNotificationConfig: z.unknown().optional(),
      historyLength,
      returnImmediately: z.boolean().default(false),
    })
    .optional(),
});

export const TaskIdParams = z.object({ id: Id, historyLength });

export const ListTasksParams = z.object({
  contextId: Id.optional(),
  status: TaskState.optional(),
  pageSize: z.number().int().min(1).max(100).default(50),
  pageToken: z.string().max(200).default(""),
  historyLength,
  statusTimestampAfter: z.iso.datetime({ offset: true }).optional(),
  includeArtifacts: z.boolean().default(false),
});
export type ListTasksParams = z.infer<typeof ListTasksParams>;

/** Parses params, or throws InvalidParams naming our own field, never the caller's values. */
export function parseParams<T>(schema: z.ZodType<T>, params: unknown): T {
  const parsed = schema.safeParse(params);
  if (parsed.success) return parsed.data;
  const path = parsed.error.issues[0]?.path ?? [];
  const field = String(path[0] ?? "");
  throw new RpcError(
    "InvalidParamsError",
    /^[A-Za-z]{1,30}$/.test(field) ? `Invalid parameters: ${field}` : undefined,
  );
}

/** TaskNotFoundError -> TASK_NOT_FOUND (ErrorInfo.reason, specification 9.5). */
export const errorReason = (name: A2AErrorName): string =>
  name
    .replace(/Error$/, "")
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .toUpperCase();

export const rpcResult = (id: RpcId, result: unknown) => ({ jsonrpc: "2.0" as const, id, result });

/** Any error we did not throw on purpose becomes "Internal error": nothing internal leaves. */
export function rpcFailure(id: RpcId, error: unknown) {
  if (error instanceof A2AError) {
    return {
      jsonrpc: "2.0" as const,
      id,
      error: {
        code: A2A_ERROR_CODES[error.errorName],
        message: error.message,
        data: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: errorReason(error.errorName),
            domain: "a2a-protocol.org",
          },
        ],
      },
    };
  }
  const known = error instanceof RpcError ? error : new RpcError("InternalError");
  return { jsonrpc: "2.0" as const, id, error: { code: known.code, message: known.message } };
}
