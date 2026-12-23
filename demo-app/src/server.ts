import http from "node:http";
import { createOrder, getInventory, getUserProfile, listOrders, type AppResponse } from "./handlers.js";
import { errorFields, type Logger } from "./logger.js";

export async function route(method: string, url: URL, body: unknown): Promise<AppResponse> {
  const { pathname } = url;
  if (method === "GET" && pathname === "/health") {
    return { status: 200, body: { ok: true } };
  }
  const userMatch = /^\/users\/([^/]+)$/.exec(pathname);
  if (method === "GET" && userMatch) {
    return getUserProfile(userMatch[1]);
  }
  if (method === "POST" && pathname === "/orders") {
    return createOrder(body);
  }
  if (method === "GET" && pathname === "/orders") {
    return listOrders(url.searchParams.get("limit") ?? "10");
  }
  if (method === "GET" && pathname === "/inventory") {
    return getInventory();
  }
  return { status: 404, body: { error: "not_found" } };
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  if (raw === "") {
    return { ok: true, value: undefined };
  }
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
}

export function createApp(logger: Logger, router: typeof route = route): http.Server {
  let counter = 0;
  return http.createServer(async (req, res) => {
    const requestId = `req-${++counter}`;
    const started = Date.now();
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://localhost");
    const routeName = `${method} ${url.pathname}`;
    let response: AppResponse;
    try {
      const parsed = parseJson(await readBody(req));
      response = parsed.ok ? await router(method, url, parsed.value) : { status: 400, body: { error: "invalid_json" } };
    } catch (err) {
      logger.log("error", "unhandled error", { requestId, route: routeName, ...errorFields(err) });
      response = { status: 500, body: { error: "internal_error" } };
    }
    const fields = { requestId, route: routeName, status: response.status, durationMs: Date.now() - started };
    if (response.status >= 500) {
      logger.log("error", "request failed", fields);
    } else if (response.status >= 400) {
      logger.log("warn", "request rejected", fields);
    } else {
      logger.log("info", "request ok", fields);
    }
    res.writeHead(response.status, { "content-type": "application/json" });
    res.end(JSON.stringify(response.body));
  });
}
