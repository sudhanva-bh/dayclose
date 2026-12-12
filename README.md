# Dayclose

Dayclose is a private screen-time check-in for friends. Upload one screenshot per device, confirm the minutes, and save it to your profile. Share any saved check-in as an accomplishment in a private group chat.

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

Open [the local app](http://localhost:5173). Click **Create a local test account** and use an email and password. Save a check-in to your profile, then create a group when you're ready to share it. Open its invite in a separate browser profile to test joining and chatting as a friend. Local email signup is enabled without email confirmation. Local Supabase Studio is available at [localhost:54323](http://localhost:54323).

## Deploy to Netlify and Supabase

1. Create a Supabase project and apply the SQL files under [supabase/migrations](supabase/migrations) in timestamp order using the SQL editor or Supabase CLI. Apply any migrations the project hasn't run yet.
2. In Supabase Auth, enable Google and configure your OAuth client. Add the callback URL shown by Supabase to the Google OAuth client. Set Supabase’s Site URL to the Netlify URL and allow redirects to the root and `/join` on that exact origin. The join route keeps the invite query parameter through sign-in.
3. Import this repository in Netlify and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` to the hosted project’s values. Use the browser publishable key. The existing Netlify configuration builds `dist`, preserves direct links, and serves the OCR assets with the app.

## PWA and Web Push notifications (iOS 16.4+ & desktop)

Dayclose is installable as a Progressive Web App ([`public/manifest.webmanifest`](public/manifest.webmanifest) and [`src/sw.js`](src/sw.js)) and shares the same notification queue, reminder schedule, and capability-scoped chat previews as Android.

1. Generate a VAPID keypair (`npx web-push generate-vapid-keys`).
2. Set `VITE_VAPID_PUBLIC_KEY` in `.env.local` (for local Vite builds) and in Netlify’s environment variables.
3. Deploy the `mobile-push` Edge Function and configure its secrets in Supabase:
   - `MOBILE_PUSH_TRIGGER_SECRET`: random shared secret for the cron caller.
   - `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`: keys from step 1.
   - `VAPID_SUBJECT`: contact URI (for example `mailto:support@yourdomain.com` or `https://yourdomain.com`). Apple Push requires a valid `mailto:` or `https://` URI.
   - Keep `FCM_SERVICE_ACCOUNT_JSON` and `FCM_PROJECT_ID` set for Android delivery.
4. Schedule the minute cron job from [supabase/snippets/schedule_mobile_push.sql](supabase/snippets/schedule_mobile_push.sql) after storing `dayclose_mobile_push_url` and `dayclose_mobile_push_secret` in Supabase Vault.

Platform notes:
- **iOS / iPadOS**: Requires **iOS 16.4+** and installing Dayclose via Safari (**Share → Add to Home Screen**). Safari browser tabs do not expose Web Push on iOS; the installed Home Screen app uses its own isolated storage and session, so sign in after opening from the Home Screen and enable toggles under **Settings → Notifications**.
- **Notification actions**: Tapping a notification opens the target group chat message, challenge, check-in page, or weekly recap directly. Web Notifications do not support Android’s inline lock-screen reply action.

## Check-ins and storage

- Phone is the primary device slot. Tab and Laptop are optional. Report one device per screenshot. If the iPhone Screen Time screen shows “All Devices,” switch to the individual device first.
- Review OCR totals in the draft. Saving locks the date and recorded totals. Deleting removes the post and screenshots, and the date stays locked.
- From **Profile**, use **Share as accomplishment** to send the device breakdown, summed time, and screenshots into the groups you choose. Use **Manage sharing** to update the audience or remove the accomplishment from those chats.
- Image recognition runs in a browser worker. It looks for the daily total in supported English iPhone and Android layouts. Confirm the suggestion or enter minutes manually. Supabase stores a resized, re-encoded image in the private `checkin-screenshots` bucket.
- Streak credit uses the storage timestamp and the draft’s saved timezone. An upload at 12:59 a.m. qualifies for the previous day after publishing. An upload at 1:00 a.m. goes into history without adding streak credit.
- Use **Discard draft** to clear unfinished screenshot uploads and **Delete check-in** to remove published screenshots. Monitor file storage and egress in the Supabase project’s usage dashboard.

## Group activity

- Use a poke to request a member’s daily screenshot in chat. Each sender can poke the same member once per group and reporting day.
- Open the sidebar **Challenges** page to pick a preset or build a private challenge. Save a check-in strictly below your daily cap for every date in its range.
- Start and accept duels in group chat. A duel finishes when both people save the required check-in. The chat shows completion without a winner, ranking, or award.
- Create a group challenge from that group’s **Challenges** tab. Choose a combined daily cap or one cap each member must meet. The roster is set at creation, and only check-ins shared with that group count. For each challenge, the cutoff is 1:00 a.m. after its last date in the creator’s timezone.
- Group owners can name badges for consecutive on-time check-ins shared with the group. Personal goals and earned badges appear on the profile, along with completed weekly recaps that can be shared in chat.
- New profiles are visible to signed-in members by default. Members can make their profile private from **Customize profile**. A visible profile exposes usage totals and achievements. Group access controls screenshots, chats, and group badge details.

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

Browser tests use installed Chrome on desktop, Chrome in Android phone emulation, and Playwright WebKit in iPhone emulation. The sharing test creates throwaway local accounts and a group to check private saving, sharing, chat, and access after unsharing or removing a member.
