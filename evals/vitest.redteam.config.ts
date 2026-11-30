import { defineConfig } from "vitest/config";

// Runs only the real-model red team (evals/redteam/real.task.ts, D65), never part of `npm test`:
// it calls a model through the local probe Worker and resumes from the answer cache.
export default defineConfig({
  test: {
    include: ["redteam/real.task.ts"],
    testTimeout: 6 * 3_600_000,
  },
});
