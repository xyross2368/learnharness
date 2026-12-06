export const ANTIGRAVITY_PROVIDER = "antigravity";

/** Installation/version only. Never an authentication, quota, or billing verdict. */
export interface AntigravityStatus {
	state: "not-found" | "meets-minimum" | "update-required" | "version-unchecked";
	version: string | null;
	minimumVersion: string;
}

// --output-format json in print mode (`agy -p`) shipped in agy 1.1.22.
export const ANTIGRAVITY_MINIMUM_VERSION = "1.1.22";
// ACP image prompts were introduced in agy 1.5.0.
export const ANTIGRAVITY_IMAGE_MINIMUM_VERSION = "1.5.0";
