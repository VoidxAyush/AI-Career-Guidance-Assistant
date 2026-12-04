import { authenticatedClients, jsonResponse, optionsResponse } from "../_shared/http.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return optionsResponse();
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const context = await authenticatedClients(request);
  if ("error" in context) return context.error;

  const { data: admin, error: adminError } = await context.adminClient
    .from("admin_users")
    .select("user_id")
    .eq("user_id", context.user.id)
    .maybeSingle();
  if (adminError) {
    console.error("Could not verify site administrator:", adminError);
    return jsonResponse({ error: "Could not verify metrics access." }, 500);
  }
  if (!admin) return jsonResponse({ error: "Not found." }, 404);

  const { data, error } = await context.adminClient.rpc("get_admin_metrics");
  if (error) {
    console.error("Could not load site metrics:", error);
    return jsonResponse({ error: "Could not load site metrics." }, 500);
  }

  return jsonResponse({ metrics: data });
});
