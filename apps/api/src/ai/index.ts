import { config } from "../config";
import { claudeProvider } from "./claude";
import { geminiProvider } from "./gemini";
import type { AiProvider } from "./provider";

const useClaude = (config.AI_PROVIDER ?? (config.ANTHROPIC_API_KEY ? "claude" : "gemini")) === "claude";
let current: AiProvider = useClaude ? claudeProvider : geminiProvider;
export const providerName = useClaude ? "claude" : "gemini";
export const ai = (): AiProvider => current;
/** Tests only: replace the provider with a fake. */
export const setAi = (p: AiProvider) => {
  current = p;
};
export * from "./provider";
