import { MAX_COMPOSER_IMAGE_BYTES, MAX_COMPOSER_IMAGES } from "../core/plugin-submissions.ts";
import { CustomBodyLimitError, readBoundedJson } from "./custom-provider-body.ts";

// Leave the original 26 MiB JSON allowance for fields other than the image bytes.
const jsonAllowance = 26 * 1024 * 1024;
const encodedImageLimit = Math.ceil(MAX_COMPOSER_IMAGE_BYTES / 3) * 4;
export const MAX_CHAT_SUBMISSION_BYTES = jsonAllowance + MAX_COMPOSER_IMAGES * encodedImageLimit;

export async function readChatSubmissionBody(request: Request): Promise<{ body: unknown } | { refusal: Response }> {
	try {
		return { body: await readBoundedJson(request, MAX_CHAT_SUBMISSION_BYTES) };
	} catch (error) {
		if (error instanceof CustomBodyLimitError) {
			return { refusal: Response.json({ error: "Chat request exceeds the supported size. Your input has been kept." }, { status: 413 }) };
		}
		return { refusal: Response.json({ error: "Invalid JSON body" }, { status: 400 }) };
	}
}
