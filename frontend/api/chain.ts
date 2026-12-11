// Hosted twin of the dev server's /chain proxy (see vite.config.ts): forwards
// Blockfrost-style calls to Demeter. The API key stays in this function's
// environment and never reaches the browser.
async function forward(request: Request): Promise<Response> {
  const key = (process.env.DEMETER_API_KEY || "").trim();
  const network = (process.env.CARDANO_NETWORK || "preprod").trim();
  if (!key) return Response.json({ error: "DEMETER_API_KEY is not set on this deployment" }, { status: 503 });
  const url = new URL(request.url);
  const path = url.searchParams.get("path") ?? "";
  url.searchParams.delete("path");
  if (path.includes("..")) return Response.json({ error: "bad path" }, { status: 400 });
  const qs = url.searchParams.toString();
  const target = `https://${key}.cardano-${network}.blockfrost-m1.demeter.run/api/v0/${path}${qs ? `?${qs}` : ""}`;
  const headers: Record<string, string> = {};
  const type = request.headers.get("content-type");
  if (type) headers["content-type"] = type;
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
  try {
    const r = await fetch(target, { method: request.method, headers, body });
    const out = new Headers({ "cache-control": "no-store" });
    const rt = r.headers.get("content-type");
    if (rt) out.set("content-type", rt);
    return new Response(await r.arrayBuffer(), { status: r.status, headers: out });
  } catch (e) {
    return Response.json({ error: "upstream unreachable", message: String(e) }, { status: 502 });
  }
}

export const GET = forward;
export const POST = forward;
