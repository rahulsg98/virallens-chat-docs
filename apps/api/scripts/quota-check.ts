// Dev-only: which Gemini models currently accept a request with this key?
import { GoogleGenAI } from "@google/genai";
import { config } from "../src/config";

const ai = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });
for (const m of ["gemini-3.5-flash", "gemini-2.5-flash", "gemini-3.5-flash-lite"]) {
  try {
    const r = await ai.models.generateContent({ model: m, contents: "Say OK" });
    console.log(m, "OK", r.text?.trim());
  } catch (e) {
    const s = String((e as Error).message);
    console.log(m, "ERR", (s.match(/quotaId[^,]*|"quotaValue":"\d+"|retryDelay":"[^"]*"/g) ?? [s.slice(0, 120)]).join(" "));
  }
}
