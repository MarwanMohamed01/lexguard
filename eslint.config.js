import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  {
    ignores: [
      "**/node_modules/",
      "**/.wrangler/",
      "**/dist/",
      "**/worker-configuration.d.ts",
      "evals/.evalite/",
      // Types of a plain .mjs script; checked by the Worker's tsc, which imports it.
      "scripts/*.d.mts",
    ],
  },
  js.configs.recommended,
  // Type-aware rules: catch unawaited promises, unsafe `any`, impossible conditions.
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    // Repo and eval scripts run in Node.
    files: [
      "scripts/**/*.mjs",
      "apps/*/scripts/**/*.mjs",
      "evals/**/*.mjs",
      "experiments/**/*.mjs",
    ],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        URL: "readonly",
        fetch: "readonly",
        Buffer: "readonly",
        TextEncoder: "readonly",
        crypto: "readonly",
        setTimeout: "readonly",
      },
    },
  },
);
