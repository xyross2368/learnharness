import { NextResponse, type NextRequest } from "next/server";
import { apiRequestRefusal } from "./src/server/desktop-access.ts";

/** Protects API methods, including SSE and spending/settings routes. The
 * document, chat, and steer routes enforce the same all-method policy inside
 * their handlers so they can read bodies larger than Next's Proxy buffer.
 * No public callback or worker bypass: legitimate self-HTTP still needs the capability. */
export function proxy(request: NextRequest) {
	const refusal = apiRequestRefusal(request);
	if (refusal) {
		return NextResponse.json(
			{ error: refusal },
			{ status: 403, headers: { "Cache-Control": "no-store" } },
		);
	}
	return NextResponse.next();
}

export const config = {
	// Keep /api itself and the streamed routes' siblings covered.
	matcher: ["/api", "/api/((?!(?:chat|chats/[^/]+/steer|chats/import/chatgpt|plugins/[^/]+/documents/markdown)/?$).*)"],
};
