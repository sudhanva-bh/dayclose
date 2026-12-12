# Dayclose website parity handoff

Update the Dayclose website in `S:\Code\screentime` using the Android screenshots in this directory as visual references. The Flutter source is in `S:\Code\dayclose-mobile\lib`. Work with the website’s existing React components, design tokens, responsive layouts, and local edits. Build the interface with HTML and CSS so the layouts remain usable with a keyboard, screen reader, and larger text.

Start with the [dashboard](03-today.png), [active sync](06-check-in-sync-active.png), [group chat](13-group-chat.png), [public profile](19-public-profile-activity.png), [preset detail](26-challenge-preset.png), and [challenge calendar](28-challenge-calendar.png). The screenshots render the native UI with sample accounts, messages, and screen time.

## Challenges

Start with `src/challenges.tsx`, `src/model.ts`, `src/api.ts`, and the routes in `src/main.tsx`. Use `22`–`29` for the personal flow, and `17` and `43` for group challenges.

- Give presets and started challenges their own routes. Suggested paths are `/challenges/presets/:slug`, `/challenges/:id`, and `/groups/:groupId/challenges/:id`. Link to started challenges from the list, the Today/Profile summaries, and group challenges. Preserve return navigation and support opening a detail link directly.
- Port all nine presets and their exact built-in descriptions from `lib/challenges.dart`. The preset page displays its written description, daily cap, duration, grace allowance, and dates as text. Its **Start challenge** action starts today in the user's reporting timezone. It saves the built-in description and opens the progress page. Group presets use the fixed per-member rule.
- Keep the editable form under **Custom challenge**. Include the title, optional instructions, daily cap, start and end dates, and grace days. Group custom challenges also choose combined or per-member scoring. Support up to 180 days, a start date up to a year ahead, and up to 30 grace days on challenges lasting at least a week. The grace allowance must be less than the duration.
- Use the live migration `20261212000600_long_challenges.sql`. Call `start_personal_challenge` or `start_group_challenge` with a stable client-generated `challenge_id` for retries. Pass `challenge_title`, `instructions`, `start_date`, `end_date`, `cap_minutes`, and `grace_count`. For groups also pass `target_group` and `challenge_mode`. Read progress through `challenge_details(target_id, target_group)` with the group argument omitted for personal challenges. Keep the existing list RPCs.
- Show days recorded, within-cap days, over-cap days and grace remaining. Use a monthly calendar with clear distinctions for within cap, over cap, no total, and upcoming dates. Make each date inspectable with a keyboard. Let the server's status drive completion and failure. A day over the cap consumes one grace day, and all dates still need a total. New challenges count totals equal to the cap as within it. Legacy challenges use their existing strict threshold.
- Personal challenges prioritize saved check-ins, then use finalized private device totals. Group challenges use check-ins shared with that group by the starting participants. The portal should preserve this privacy boundary.

## Dashboard and check-in

Use `03`–`09` alongside `src/pages.tsx`, `src/checkin.tsx`, and `src/insights.tsx`.

- Make the selected reporting date easy to change without losing context. Give the date's totals, seven-day trend, and activity heatmap distinct sections. Show named phone, tablet, and laptop slots with a clear connected/synced indicator where applicable. Use the existing `get_device_screen_time` and `get_device_screen_time_week` RPCs.
- Distinguish a saved screenshot check-in from a synced total. Where the user has an active sync connection for the selected device, show the sync status, daily total, and a path to review saved entries. Hide the screenshot upload affordance in that active state. Keep the manual flow available for an unsynced device. Use supported server connection data for status and avoid implying a synced date has a total when that value is missing.
- Android Usage Access and **Sync now** are device actions. On the web, instruct users to enable sync on their Android phone or tablet and use the website to display known devices and totals.

## Groups and profiles

Use `10`–`21` and `30`–`41`. The existing web implementation spans `src/chat.tsx`, `src/pages.tsx`, `src/profile-social.tsx`, `src/social.tsx`, and `src/ui.tsx`.

- Use an inbox-style group list with previews and search. Inside each group, provide clear access to Chat, Check-ins, Challenges, and Members. Preserve the existing reply, poke, duel, shared accomplishment, and invite flows. Keep private source details out of shared views.
- Use the same profile header and tab layout for the signed-in user and other people. Show Activity, Goals & badges or Badges as appropriate, and History. Other people's pages should use the public-profile response. Limit controls such as editing, personal goals, private history, and Settings to the signed-in user, and respect whether the other profile is private.
- Put Settings behind the profile settings icon. Keep reporting timezone and device names easy to find. In the weekly recap, use the latest completed Monday–Sunday week in the account timezone and allow navigation to earlier weeks.
- Use the notification screenshots for information architecture. Android FCM preferences belong to a registered Android installation. Any browser notification control should reflect a supported browser delivery mechanism and its own consent state.

## Verification

Run the website build and existing tests. Add focused checks for the preset-to-start flow, a scheduled custom challenge, a long challenge with grace and missing days, and access to another user's profile. Verify date boundaries in the reporting timezone, narrow and desktop widths, direct links, keyboard access, and reduced motion. Use fixture data for chat and check-ins.
