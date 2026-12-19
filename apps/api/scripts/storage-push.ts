// Copies files already on this server's disk into the Supabase buckets. Safe to run again: files already there are skipped.
import { pushExisting, storageOn } from "../src/lib/storage.js";

if (!storageOn()) { console.error("Set SUPABASE_URL and SUPABASE_SECRET_KEY first"); process.exit(1); }
for (const [bucket, n] of Object.entries(await pushExisting())) console.log(`${bucket}: ${n} file(s) copied`);
