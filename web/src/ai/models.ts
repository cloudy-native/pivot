/** Model catalogue and cost maths. Prices are USD per million tokens. */

export interface Model {
  id: string;
  name: string;
  input: number;
  output: number;
  cached: number;
  note: string;
}

export const MODELS: Model[] = [
  { id: "amazon-ergo", name: "Amazon Ergo", input: 1, output: 3, cached: 0.03, note: "Default. Fast, cheap, good at structure." },
  // Placeholders to show the picker; replace with real Bedrock models and prices.
  { id: "small", name: "Small model (placeholder)", input: 0.2, output: 0.8, cached: 0.01, note: "Cheapest; simple extraction." },
  { id: "large", name: "Large model (placeholder)", input: 5, output: 25, cached: 0.5, note: "Hard planning and long context." },
];
export const DEFAULT_MODEL = MODELS[0].id;

export interface Usage {
  input: number;
  cached: number;
  output: number;
}

export const cost = (m: Model, u: Usage) => (u.input * m.input + u.cached * m.cached + u.output * m.output) / 1e6;

export function money(usd: number) {
  if (usd === 0) return "$0";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}

export const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** ~4 characters per token, the usual rule of thumb for English. */
export const countTokens = (s: string) => Math.ceil(s.length / 4);
