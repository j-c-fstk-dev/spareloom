import { writeFileSync } from "node:fs";
const url = new URL(process.env.SUPABASE_URL);
if (url.protocol !== "https:" || url.origin !== url.href.replace(/\/$/, ""))
  throw Error("Expected an HTTPS project origin.");
const key = process.env.SUPABASE_PUBLISHABLE_KEY;
if (!key?.startsWith("sb_publishable_"))
  throw Error("Set a Supabase publishable key (sb_publishable_...).");
writeFileSync(
  new URL("config.json", import.meta.url),
  JSON.stringify({ url: url.origin, key }),
);
