import { compactStudySession } from "@/src/server";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	return compactStudySession((await params).id);
}
