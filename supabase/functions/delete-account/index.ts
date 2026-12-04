import { authenticatedClients, corsHeaders, jsonResponse, optionsResponse } from "../_shared/http.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return optionsResponse();
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const context = await authenticatedClients(request);
  if ("error" in context) return context.error;

  const { error } = await context.adminClient.auth.admin.deleteUser(context.user.id);
  if (error) {
    console.error("Could not delete account:", error);
    return jsonResponse({ error: "Could not delete this account." }, 500);
  }

  return new Response(null, { status: 204, headers: corsHeaders });
});
