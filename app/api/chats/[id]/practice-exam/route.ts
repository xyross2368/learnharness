import { updatePracticeExam } from "@/src/server";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	return updatePracticeExam((await params).id, request);
}
