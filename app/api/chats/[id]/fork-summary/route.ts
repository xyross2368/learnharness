import { forkStudySession } from "@/src/server";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	return forkStudySession((await params).id);
}
