import { geminiProvider } from "./gemini";
import type { AiProvider } from "./provider";

let current: AiProvider = geminiProvider;
export const ai = (): AiProvider => current;
/** Tests only: replace the provider with a fake. */
export const setAi = (p: AiProvider) => {
  current = p;
};
export * from "./provider";
