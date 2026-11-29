import { createClient } from "@supabase/supabase-js";

function required(name) {
  const value = process.env[name];
  if (!value || value.startsWith("ISI_")) {
    throw Object.assign(new Error(`Environment ${name} belum diatur.`), { status: 500, code: "ENV_NOT_CONFIGURED" });
  }
  return value;
}
export function adminDb() {
  return createClient(required("SUPABASE_URL"), required("SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}
export async function authenticatedUser(req) {
  const header = req.headers.authorization || "";
  const token = header.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) throw Object.assign(new Error("Login diperlukan."), { status: 401, code: "AUTH_REQUIRED" });
  const client = createClient(required("SUPABASE_URL"), required("SUPABASE_PUBLISHABLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const { data, error } = await client.auth.getUser(token);
  if (error || !data?.user) throw Object.assign(new Error("Sesi tidak valid."), { status: 401, code: "INVALID_SESSION" });
  return data.user;
}
