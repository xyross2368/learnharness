import { updateFormulaPin } from "@/src/server";

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
	return updateFormulaPin((await params).id, request);
}
