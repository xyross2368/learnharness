import { handleChatRequest, protectedPostRoute } from "@/src/server";

const handlers = protectedPostRoute(request => handleChatRequest(request));
export const POST = handlers.POST;
export const OPTIONS = handlers.OPTIONS;
export const GET = handlers.GET;
export const HEAD = handlers.HEAD;
export const PUT = handlers.PUT;
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
