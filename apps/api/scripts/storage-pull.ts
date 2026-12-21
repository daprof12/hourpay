// Downloads files that are in the Supabase buckets but not on this disk (the nightly backup; a restore to a new server).
import { pullAll, storageOn } from "../src/lib/storage.js";

if (!storageOn()) { console.error("Set SUPABASE_URL and SUPABASE_SECRET_KEY first"); process.exit(1); }
for (const [bucket, n] of Object.entries(await pullAll())) console.log(`${bucket}: ${n.total} file(s), ${n.fetched} downloaded`);
