import { exportStudyHtml } from "@/src/server";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
	return exportStudyHtml((await params).id, request);
}
