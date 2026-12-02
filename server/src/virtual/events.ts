/**
 * Event templates for the virtual economy. Every effect is an explicit, configurable rule —
 * the applied rule is stored with each event so learners can see exactly why prices moved.
 */
export type Scope = "company" | "industry" | "market";
export interface EventTemplate {
  id: string;
  title: string;
  scope: Scope;
  /** Industries this template can target (company/industry scope). Empty = any. */
  industries?: string[];
  headline: string; // {name} {ticker} {industry} placeholders
  body: string;
  effects: { fairValuePct: number; sentiment: number; growthDelta?: number; revenuePct?: number };
  /** For market-wide rate events: per-industry multiplier on fairValuePct. */
  sensitivity?: Record<string, number>;
  rateDelta?: number;
  weight: number;
}

const RATE_SENS = { Technology: 1.6, "Artificial Intelligence": 1.8, "Clean Energy": 1.5, Biotech: 1.4, "Consumer Goods": 0.8, Banking: -0.6, Automotive: 1.1, Utilities: 1.2, Retail: 0.9, Media: 1.0 };

export const TEMPLATES: EventTemplate[] = [
  { id: "ai_breakthrough", title: "AI breakthrough", scope: "company", industries: ["Artificial Intelligence", "Technology"], headline: "{name} ({ticker}) unveils breakthrough model, claims 3× efficiency gain", body: "Management says the new architecture cuts compute costs dramatically. Analysts in the simulation raise long-term growth assumptions.", effects: { fairValuePct: 0.14, sentiment: 0.5, growthDelta: 0.04 }, weight: 2 },
  { id: "earnings_miss", title: "Earnings miss", scope: "company", headline: "{name} misses earnings expectations; guidance cut", body: "Quarterly earnings came in below consensus and the company lowered its outlook.", effects: { fairValuePct: -0.09, sentiment: -0.45, growthDelta: -0.02, revenuePct: -0.03 }, weight: 3 },
  { id: "earnings_beat", title: "Earnings beat", scope: "company", headline: "{name} tops estimates as margins expand", body: "Revenue and profit both exceeded expectations in the latest quarter.", effects: { fairValuePct: 0.07, sentiment: 0.35, growthDelta: 0.01, revenuePct: 0.03 }, weight: 3 },
  { id: "vehicle_recall", title: "Vehicle recall", scope: "company", industries: ["Automotive"], headline: "{name} recalls 400,000 vehicles over braking defect", body: "The recall is expected to cost hundreds of millions and may dent brand perception.", effects: { fairValuePct: -0.08, sentiment: -0.5, revenuePct: -0.02 }, weight: 2 },
  { id: "bank_liquidity", title: "Liquidity crisis", scope: "company", industries: ["Banking"], headline: "{name} faces deposit outflows amid liquidity concerns", body: "Depositors withdrew funds after reports of unrealised bond losses. Contagion fears weigh on the sector.", effects: { fairValuePct: -0.22, sentiment: -0.8 }, weight: 1 },
  { id: "merger", title: "Merger announced", scope: "company", headline: "{name} agrees to merge with a larger rival at a 25% premium", body: "The deal is expected to close next quarter pending regulatory approval.", effects: { fairValuePct: 0.2, sentiment: 0.6 }, weight: 1 },
  { id: "product_launch", title: "Product launch", scope: "company", headline: "{name} launches flagship product to strong early reviews", body: "Pre-orders reportedly exceed internal targets.", effects: { fairValuePct: 0.05, sentiment: 0.3, growthDelta: 0.01 }, weight: 2 },
  { id: "rate_hike", title: "Rate hike", scope: "market", headline: "Central bank raises rates by 50bp to fight inflation", body: "Higher discount rates weigh most on long-duration growth sectors; banks benefit from wider margins.", effects: { fairValuePct: -0.05, sentiment: -0.25 }, sensitivity: RATE_SENS, rateDelta: 0.005, weight: 1 },
  { id: "rate_cut", title: "Rate cut", scope: "market", headline: "Central bank cuts rates by 25bp as growth slows", body: "Lower rates support valuations, especially for growth sectors.", effects: { fairValuePct: 0.03, sentiment: 0.2 }, sensitivity: RATE_SENS, rateDelta: -0.0025, weight: 1 },
  { id: "economic_shock", title: "Economic shock", scope: "market", headline: "Surprise contraction in manufacturing data sparks recession fears", body: "Cyclical sectors fall hardest; defensives hold up better.", effects: { fairValuePct: -0.07, sentiment: -0.5 }, sensitivity: { Automotive: 1.5, Retail: 1.3, Banking: 1.4, "Consumer Goods": 0.5, Utilities: 0.4, Technology: 1.1, "Artificial Intelligence": 1.1, Biotech: 0.7, "Clean Energy": 1.0, Media: 1.0 }, weight: 1 },
  { id: "sector_regulation", title: "Sector regulation", scope: "industry", headline: "Regulators propose new rules for the {industry} industry", body: "Compliance costs are expected to rise across the industry.", effects: { fairValuePct: -0.05, sentiment: -0.3 }, weight: 1 },
];
export const findTemplate = (id: string) => TEMPLATES.find((t) => t.id === id);
