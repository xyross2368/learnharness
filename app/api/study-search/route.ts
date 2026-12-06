import { searchStudyCommands } from "@/src/server";

export function GET(request: Request) {
	return searchStudyCommands(request);
}
