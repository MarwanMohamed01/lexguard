// Entry point of the Lexguard Worker. Cloudflare calls `fetch` once per HTTP request, and
// runs the exported Workflow classes (bound in wrangler.jsonc) as background jobs.
import { handle } from "./app";
import { limitsFrom } from "./budget";
import { vectorIndex, workersAiEmbedder } from "./indexing";
import { CONVERSION_OPTIONS } from "./upload";

export { ChunkDocument } from "./chunking";
export { IndexDocument } from "./indexing";
export { ExtractDocument } from "./extraction";
export { ReviewDocument } from "./reviewing";
export { TenantAuth } from "./tenant-auth";

export default {
  fetch(request, env): Promise<Response> {
    // Kill switch (D66): no new extraction or review starts (503); running jobs stop at their
    // next model call (budget.ts).
    const stopped = limitsFrom(env).killSwitch;
    return handle(request, env, {
      convert: (file) => env.AI.toMarkdown(file, CONVERSION_OPTIONS),
      startChunking: async (params) => {
        // The ticket doubles as the instance ID: one instance per ticket, never two.
        await env.CHUNK_DOCUMENT.create({ id: params.jobId, params });
      },
      startIndexing: async (params) => {
        await env.INDEX_DOCUMENT.create({ id: params.jobId, params });
      },
      search: { embed: workersAiEmbedder(env.AI), vectors: vectorIndex(env) },
      startExtraction: stopped
        ? undefined
        : async (params) => {
            await env.EXTRACT_DOCUMENT.create({ id: params.jobId, params });
          },
      startReview: stopped
        ? undefined
        : async (params) => {
            await env.REVIEW_DOCUMENT.create({ id: params.jobId, params });
          },
    });
  },
} satisfies ExportedHandler<Env>;
