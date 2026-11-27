import type { ModelUsage } from "./router";

// What a model call costs, in Workers AI Neurons (the unit of the free daily allowance).
// Source: https://developers.cloudflare.com/workers-ai/platform/pricing/ , read 2026-11-27
// (D54). Prices change: re-read the page before trusting these for money.
export const PRICES_CHECKED = "2026-11-27";

export interface NeuronPrice {
  /** Neurons per million input tokens. */
  input: number;
  /** Neurons per million output tokens. */
  output: number;
}

export const NEURON_PRICES: Readonly<Record<string, NeuronPrice>> = {
  "@cf/google/gemma-4-26b-a4b-it": { input: 9_091, output: 27_273 },
  "@cf/openai/gpt-oss-20b": { input: 18_182, output: 27_273 },
  "@cf/openai/gpt-oss-120b": { input: 31_818, output: 68_182 },
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": { input: 26_668, output: 204_805 },
  "@cf/meta/llama-3.1-8b-instruct-fp8": { input: 13_778, output: 26_128 },
  "@cf/qwen/qwen3-30b-a3b-fp8": { input: 4_625, output: 30_475 },
};

/** Neurons for one call. An unknown model throws: a silent zero would hide real spending. */
export function neuronsFor(model: string, usage: ModelUsage): number {
  const price = Object.hasOwn(NEURON_PRICES, model) ? NEURON_PRICES[model] : undefined;
  if (price === undefined) throw new RangeError(`no Neuron price for model ${model}`);
  if (usage.inputTokens < 0 || usage.outputTokens < 0) throw new RangeError("negative tokens");
  return (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000;
}
