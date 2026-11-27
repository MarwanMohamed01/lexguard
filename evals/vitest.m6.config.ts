import { defineConfig } from "vitest/config";

// Runs only the M6 measurement (evals/contractnli/m6.task.ts): reads saved answers, calls no
// model, writes evals/results/m6-*.json. Never part of `npm test`.
export default defineConfig({
  test: { include: ["contractnli/m6.task.ts"], testTimeout: 600_000 },
});
