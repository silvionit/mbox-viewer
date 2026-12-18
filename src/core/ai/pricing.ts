// Published prices, US dollars per million tokens (input, output), standard tier, as of 2026-12-18.
// Batch processing is half price. Unknown models fall back to a deliberately high price so a
// spending cap still stops in time.

const CLAUDE: [RegExp, number, number][] = [
  [/fable-5-2|mythos-5-2/, 8, 40],
  [/fable-5|mythos-5/, 10, 50],
  [/opus-5-5/, 4, 20],
  [/opus-(5|4-[5-9])/, 5, 25],
  [/sonnet-5/, 2, 10],
  [/sonnet-4/, 3, 15],
  [/haiku-5-5/, 0.1, 0.5],
  [/haiku-4/, 1, 5],
];

const GEMINI: [RegExp, number, number][] = [
  [/gemini-4-carbon/, 4, 20],
  [/gemini-4-neon/, 3, 15],
  [/gemini-4-hydrogen/, 1.5, 7.5],
  [/gemini-3\.[68]-flash/, 0.75, 3.75],
  [/gemini-3\.5-flash-lite/, 0.3, 2.5],
  [/gemini-3\.1-pro/, 2, 12],
  [/gemini-3\.1-flash-lite/, 0.25, 1.5],
  [/gemini-3-flash/, 0.5, 3],
  [/gemini-2\.5-flash-lite/, 0.1, 0.4],
  [/gemini-2\.5-flash/, 0.3, 2.5],
  [/gemini-2\.5-pro/, 1.25, 10],
];

const FALLBACK: [number, number] = [5, 25];

export function price(provider: string, model: string): { input: number; output: number; known: boolean } {
  const table = provider === "gemini" ? GEMINI : provider === "claude-api" ? CLAUDE : [];
  for (const [re, i, o] of table) if (re.test(model)) return { input: i, output: o, known: true };
  return { input: FALLBACK[0], output: FALLBACK[1], known: false };
}

export function cost(provider: string, model: string, inputTokens: number, outputTokens: number, batch = false): number {
  const p = price(provider, model);
  const c = (inputTokens * p.input + outputTokens * p.output) / 1e6;
  return batch ? c / 2 : c;
}

/** Rough cost of scanning n messages: about 1,000 tokens in and 60 out per message, plus prompt overhead. */
export function estimateCost(provider: string, model: string, n: number, batch = false): number {
  if (n <= 0) return 0;
  return cost(provider, model, n * 1000 + Math.ceil(n / 25) * 600, n * 60, batch);
}
