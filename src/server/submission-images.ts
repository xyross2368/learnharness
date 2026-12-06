import type { ImageContent } from "@earendil-works/pi-ai";
import type { PiEngine } from "../agent/models.ts";
import { detectSupportedImageMimeType, processImage } from "../agent/image-processing/index.ts";
import { MAX_COMPOSER_IMAGE_BYTES, MAX_COMPOSER_IMAGES, validatePluginSubmissionImageArray, validatePluginSubmissionImages, type PluginSubmissionImages } from "../core/plugin-submissions.ts";
import { ChatInputError } from "../core/input-events.ts";
import { preparePluginProblemSubmissionImages, type PluginProblemSubmissionImages } from "../core/plugin-submissions.ts";

type ImageEngine = Pick<PiEngine, "model">;
const submissionMaxDimension = 2000;
const submissionMaxBase64Bytes = 2 * 1024 * 1024;

/** Only admission policy, not a second provider/model resolver. The caller
 * supplies the actual engine it will dispatch (or the captured live model). */
export function submissionImagePolicyKey(engine: ImageEngine): string {
	const resize = engine.model.inputLimits?.images?.resize;
	return JSON.stringify([engine.model.provider, engine.model.id, engine.model.input.includes("image"),
		resize?.maxWidth, resize?.maxHeight, resize?.maxBytes, resize?.jpegQuality]);
}

/** Strict native blocks only. The decoder below verifies the entire image;
 * signature sniffing also prevents a false MIME declaration reaching it. */
export async function prepareSubmissionImages(
	images: readonly Readonly<ImageContent>[] | undefined,
	engine: ImageEngine,
	channel: "composer" | "submission" = "submission",
): Promise<ImageContent[] | undefined> {
	if (images === undefined) return undefined;
	try { images = validatePluginSubmissionImageArray(images); }
	catch (error) { throw new ChatInputError(error instanceof Error ? error.message : "Invalid submitted images"); }
	if (images.length === 0) return undefined;
	if (!engine.model.input.includes("image")) throw new ChatInputError("The selected model does not support images. Your input has been kept.");
	const composer = channel === "composer";
	if (composer && images.length > MAX_COMPOSER_IMAGES) throw new ChatInputError("You can attach up to 10 images per message. Your input has been kept.");
	// Capture bytes and policy before the first await; caller-owned mutations
	// must not alter an in-flight submission or its later image channels.
	const resizeOptions = { ...engine.model.inputLimits?.images?.resize };
	resizeOptions.maxWidth = Math.min(resizeOptions.maxWidth ?? submissionMaxDimension, submissionMaxDimension);
	resizeOptions.maxHeight = Math.min(resizeOptions.maxHeight ?? submissionMaxDimension, submissionMaxDimension);
	resizeOptions.maxBytes = Math.min(resizeOptions.maxBytes ?? submissionMaxBase64Bytes, submissionMaxBase64Bytes);
	const captured = images.map(image => {
		const padding = image.data.endsWith("==") ? 2 : image.data.endsWith("=") ? 1 : 0;
		if (composer && image.data.length / 4 * 3 - padding > MAX_COMPOSER_IMAGE_BYTES) {
			throw new ChatInputError("Each image must be 25 MiB or smaller. Your input has been kept.");
		}
		const bytes = Buffer.from(image.data, "base64");
		// The existing file-tool sniffer intentionally excludes animated PNG.
		// Submission PNGs may still be decoded by the real processor; do not
		// silently narrow the approved PNG format family to static files.
		const detected = detectSupportedImageMimeType(bytes) ?? (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "image/png" : null);
		if (!bytes.length || bytes.toString("base64") !== image.data || detected !== image.mimeType)
			throw new ChatInputError("Submitted image bytes do not match their declared format");
		return { bytes, mimeType: image.mimeType };
	});
	const prepared: ImageContent[] = [];
	for (const image of captured) {
		try {
			const result = await processImage(image.bytes, image.mimeType, { resizeOptions });
			if (!result.ok) throw new Error("Image processing failed");
			// Processor hints are not learner text; only normalized image bytes
			// become accepted native content. Never substitute an omission marker.
			prepared.push({ type: "image", data: result.data, mimeType: result.mimeType });
		} catch {
			throw new ChatInputError("Could not prepare the submitted image. Your input has been kept.");
		}
	}
	return prepared;
}

export async function prepareProblemSubmissionImageChannels(images: PluginProblemSubmissionImages | undefined, engine: ImageEngine): Promise<PluginProblemSubmissionImages | undefined> {
	if (images === undefined) return undefined;
	try { images = preparePluginProblemSubmissionImages(images); }
	catch { throw new ChatInputError("Invalid problem submission images"); }
	const [submission, thinking] = await Promise.all([prepareSubmissionImages(images.submission, engine), prepareSubmissionImages(images.thinking, engine)]);
	return submission || thinking ? { ...(submission ? { submission } : {}), ...(thinking ? { thinking } : {}) } : undefined;
}

export async function prepareSubmissionImageChannels(
	images: PluginSubmissionImages | undefined,
	engine: ImageEngine,
): Promise<PluginSubmissionImages | undefined> {
	if (images === undefined) return undefined;
	try { images = validatePluginSubmissionImages(images); }
	catch (error) { throw new ChatInputError(error instanceof Error ? error.message : "Invalid submitted image channels"); }
	// Start all preparations synchronously so every channel is captured before
	// processing yields; even direct server callers cannot mutate later ones.
	const [answer, thinking, readingThinking] = await Promise.all([
		prepareSubmissionImages(images.answer, engine),
		prepareSubmissionImages(images.thinking, engine),
		prepareSubmissionImages(images.readingThinking, engine),
	]);
	if (!answer && !thinking && !readingThinking) return undefined;
	return { ...(answer ? { answer } : {}), ...(thinking ? { thinking } : {}), ...(readingThinking ? { readingThinking } : {}) };
}
