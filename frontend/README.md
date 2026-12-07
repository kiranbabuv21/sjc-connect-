# Frontend

Vite + React + TypeScript transport application. Install from the repository root with `npm install --prefix frontend`; run from the root with `npm run dev`, or directly with `npm run dev` in this directory.

Set the Supabase project URL and public publishable key in `src/supabaseClient.js` to connect the app. Keep the service-role key only in the Supabase Edge Function environment. See the repository root `README.md` for ordered schema migrations, function deployment, role setup, security notes, and current limitations.