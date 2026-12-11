// Dev-only: time the answer call on a fixed calculation prompt under different thinking settings.
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { config } from "../src/config";
import { ANSWER_SYSTEM_PROMPT } from "../src/ai/prompts";

const ai = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });
const prompt = `<source id="1" document="Travel Policy" section="2. Hotel caps (per night, EUR)">
| City tier | Example cities | Hotel cap | Meals per day |
| --- | --- | --- | --- |
| Tier 1 | London, Paris, New York | 220 | 70 |
| Tier 2 | Berlin, Madrid, Bangalore | 160 | 55 |
</source>
<source id="2" document="Travel Policy" section="5. Mileage">Use of a private car is reimbursed at 0.30 EUR per kilometre.</source>
<source id="3" document="Travel Policy" section="4. Per-diem rules">Meals are paid per calendar day of travel, including the travel days. Hotel caps apply per night.</source>
<question>3 nights in London then 2 nights in Berlin, plus 250 km by private car. What is the maximum total claim for hotels, meals and mileage?</question>`;
const variants: [string, object][] = [
  ...(process.env.SKIP_DEFAULT ? [] : [["default", {}] as [string, object]]),
  ["level LOW", { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }],
  ["budget 1024", { thinkingConfig: { thinkingBudget: 1024 } }],
  ["budget 0", { thinkingConfig: { thinkingBudget: 0 } }],
];
for (const [name, extra] of variants) {
  await new Promise((r) => setTimeout(r, 20_000));
  const t = Date.now();
  try {
    const r = await ai.models.generateContent({
      model: process.argv[2] ?? config.GEMINI_CHAT_MODEL,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      config: { systemInstruction: ANSWER_SYSTEM_PROMPT, temperature: 0.1, responseMimeType: "application/json", ...extra },
    });
    const ans = (() => { try { return JSON.parse(r.text ?? "{}").answer as string; } catch { return r.text; } })();
    console.log(`${name.padEnd(12)} ${((Date.now() - t) / 1000).toFixed(1).padStart(6)}s thinking=${r.usageMetadata?.thoughtsTokenCount ?? 0} out=${r.usageMetadata?.candidatesTokenCount} | ${String(ans).replace(/\s+/g, " ").slice(0, 230)}`);
  } catch (e) {
    console.log(`${name.padEnd(12)} ERROR ${((Date.now() - t) / 1000).toFixed(1)}s ${String((e as Error).message).slice(0, 150)}`);
  }
}
