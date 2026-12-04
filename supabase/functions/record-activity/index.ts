import { authenticatedClients, corsHeaders, jsonResponse, optionsResponse } from "../_shared/http.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return optionsResponse();
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const context = await authenticatedClients(request);
  if ("error" in context) return context.error;

  const body = await request.json().catch(() => null);
  if (!body || (body.kind !== "active" && body.kind !== "sign_in")) {
    return jsonResponse({ error: "Invalid activity type." }, 400);
  }

  const { error } = await context.adminClient.rpc("record_daily_activity", {
    p_user_id: context.user.id,
    p_is_sign_in: body.kind === "sign_in",
  });
  if (error) {
    console.error("Could not record daily activity:", error);
    return jsonResponse({ error: "Could not record activity." }, 500);
  }

  return new Response(null, { status: 204, headers: corsHeaders });
});
