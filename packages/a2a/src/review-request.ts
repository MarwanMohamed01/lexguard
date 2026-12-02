// What a message asks Lexguard to do (T5, D70). The plan comes only from typed fields: one `data`
// part with the rules, and the document as one `raw` part or the ID of an uploaded document. Text
// parts, metadata and names are another agent's free text: never read, never kept.
import { z } from "zod";
import { A2AError } from "./lifecycle";
import { RpcError } from "./rpc";
import type { Message } from "./schema";

const ReviewData = z.strictObject({
  rules: z
    .array(
      z.strictObject({
        id: z.string().min(3).max(40),
        policy: z.enum(["require", "forbid"]).default("require"),
      }),
    )
    .min(1)
    .max(40),
  documentId: z.uuid().optional(),
});

export interface ReviewRequest {
  rules: { id: string; policy: "require" | "forbid" }[];
  document: { kind: "uploaded"; id: string } | { kind: "file"; base64: string };
}

export function reviewRequest(message: Message): ReviewRequest {
  if (message.role !== "ROLE_USER")
    throw new RpcError("InvalidParamsError", "Invalid parameters: message.role");
  if (message.parts.some((p) => p.url !== undefined))
    throw new A2AError("ContentTypeNotSupportedError", "url parts are not supported");

  const data = message.parts.filter((p) => p.data !== undefined);
  const parsed = data.length === 1 ? ReviewData.safeParse(data[0]?.data) : null;
  if (parsed?.success !== true) {
    throw new RpcError(
      "InvalidParamsError",
      'Invalid parameters: send exactly one data part {"rules": [{"id", "policy"}], "documentId"?}',
    );
  }
  const { rules, documentId } = parsed.data;
  const files = message.parts.flatMap((p) => (p.raw === undefined ? [] : [p.raw]));
  const [file] = files;
  if (files.length + (documentId === undefined ? 0 : 1) !== 1) {
    throw new RpcError(
      "InvalidParamsError",
      "Invalid parameters: send exactly one document, as a raw part or a documentId",
    );
  }
  return {
    rules,
    document:
      file === undefined
        ? { kind: "uploaded", id: (documentId ?? "").toLowerCase() }
        : { kind: "file", base64: file },
  };
}
