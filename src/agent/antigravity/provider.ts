import { createProvider, type Api, type Model, type Provider, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";
import { ANTIGRAVITY_API, ANTIGRAVITY_PROVIDER } from "./constants.ts";

const SHARED_MODEL_FIELDS = {
	api: ANTIGRAVITY_API,
	provider: ANTIGRAVITY_PROVIDER,
	baseUrl: "",
	input: ["text", "image"],
	// Pi-required placeholders, not prices: the unmodified agy CLI's own auth/routing
	// determines billing/quotas. Server pricing and client catalog report unpriced.
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	reasoning: true,
	thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" },
	contextWindow: 1_000_000,
	maxTokens: 65_536,
} satisfies Omit<Model<Api>, "id" | "name">;

export const ANTIGRAVITY_MODELS: readonly Model<Api>[] = [
	{ ...SHARED_MODEL_FIELDS, id: "gemini-4-neon", name: "Gemini 4 Neon" },
	{ ...SHARED_MODEL_FIELDS, id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
	{ ...SHARED_MODEL_FIELDS, id: "gemini-4-carbon", name: "Gemini 4 Carbon" },
	{ ...SHARED_MODEL_FIELDS, id: "gemini-4-argon", name: "Gemini 4 Argon" },
	{ ...SHARED_MODEL_FIELDS, id: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
];

export function createAntigravityProvider(streamSimple: StreamFunction<Api, SimpleStreamOptions>): Provider {
	return createProvider({
		id: ANTIGRAVITY_PROVIDER,
		name: "Google Antigravity",
		auth: { apiKey: { name: "Antigravity CLI", resolve: async () => ({ auth: {}, source: "agy CLI" }) } },
		models: ANTIGRAVITY_MODELS,
		api: { stream: streamSimple, streamSimple },
	});
}
