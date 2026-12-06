import { readMistakeVault } from "@/src/server";

export function GET(request: Request) {
	return readMistakeVault(request);
}
