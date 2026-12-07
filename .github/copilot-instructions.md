# Workspace Instructions

- The repository is organized into `frontend/` and `backend/supabase/`.
- Preserve the React + TypeScript + Vite + Tailwind stack and existing component conventions.
- Use Supabase RLS and authenticated Edge Functions for protected operations; frontend role checks are presentation only.
- Never expose the Supabase service-role key in frontend code or `VITE_` variables.
- Keep migrations versioned under `backend/supabase/migrations/` and update the root README when operational setup or scope changes.
- Demo data and simulated GPS must remain visibly labeled and must not be described as live records.
- Run `npm run build` from the repository root after frontend changes.