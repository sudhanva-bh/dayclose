# Dayclose

Dayclose is a private screen-time check-in for friends. Upload one screenshot per device, confirm the minutes, and share the device breakdown, summed time, and screenshots with your chosen groups.

## Run locally

Install Node 22.12+ and start Docker Desktop. From the project directory, run:

```sh
npm ci
npx supabase start
npx supabase status
```

Copy `.env.example` to `.env.local`. Keep the local API URL and set `VITE_SUPABASE_PUBLISHABLE_KEY` to the local **Publishable** key shown by the CLI. The legacy anon key also works if the CLI only shows that key. Use the same browser origin throughout each test session.

```sh
npm run dev -- --host localhost --strictPort
```

Open [the local app](http://localhost:5173). Click **Create a local test account** and use an email and password, then create a private group. Open its invite in a separate browser profile to test joining as a friend. Local email signup is enabled without email confirmation. Local Supabase Studio is available at [localhost:54323](http://localhost:54323).

## Deploy to Netlify and Supabase

1. Create a Supabase project and apply [the database migration](supabase/migrations/20261210000100_dayclose.sql) once using its SQL editor or the Supabase CLI.
2. In Supabase Auth, enable Google and configure your OAuth client. Add the callback URL shown by Supabase to the Google OAuth client. Set Supabase’s Site URL to the Netlify URL and allow redirects to the root and `/join` on that exact origin. The join route keeps the invite query parameter through sign-in.
3. Import this repository in Netlify and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` to the hosted project’s values. Use the browser publishable key. The existing Netlify configuration builds `dist`, preserves direct links, and serves the OCR assets with the app.

## Check-ins and storage

- Phone is the primary device slot. Tab and Laptop are optional. Report one device per screenshot. If the iPhone Screen Time screen shows “All Devices,” switch to the individual device first.
- Image recognition runs in a browser worker. It looks for the daily total in supported English iPhone and Android layouts. Confirm the suggestion or enter minutes manually. Supabase stores a resized, re-encoded image in the private `checkin-screenshots` bucket.
- Streak credit uses the storage timestamp and the draft’s saved timezone. An upload at 12:59 a.m. qualifies for the previous day after publishing. An upload at 1:00 a.m. goes into history without adding streak credit.
- Use **Discard draft** to clear unfinished screenshot uploads and **Delete check-in** to remove published screenshots. Monitor file storage and egress in the Supabase project’s usage dashboard.

## Tests

```sh
npm test
npm run build
npm run test:db
```

The SQL test uses the local database and rolls back its fixtures. Browser tests use local Supabase and the personal screenshots already in `examples/`. That folder is ignored and is outside the Netlify publish directory.

```sh
npx playwright install webkit
npm run test:e2e
```

Browser tests use installed Chrome on desktop, Chrome in Android phone emulation, and Playwright WebKit in iPhone emulation. The sharing test creates throwaway local accounts and a group.
