# Bhiwandi-only login

Decided 2026-12-03.

## Rule

- `bhiwandi@himalayaterpene.com` (Kiran, Bhiwandi godown) sees **only the Bhiwandi module**.
- Every other login is unchanged.
- Inside Bhiwandi this login can do everything the module allows it: see the list, use the
  tiles and the Self Pickup / Delivery pills, open a DO, click step buttons, Undo, upload LR.
  (Delete — "remove from Bhiwandi" — stays limited to mis@ and shishir@, as decided 2026-12-01.)

## How it works

Screen-only, like `NO_ENQ_QUOTE_EMAILS` / `canSeeEnqQuote`. No database or RLS change.

| Where | What |
|---|---|
| `src/store/index.tsx` | `BHIWANDI_ONLY_EMAILS`, `BHIWANDI_PATH = '/bhiwandi'`, store flag `isBhiwandiOnly` (email trimmed + lowercased). Background Gmail enquiry sync is off for this login. |
| `src/App.tsx` (`AuthWrapper`) | Any path other than `/bhiwandi` redirects to `/bhiwandi` — `/`, `/orders`, `/dispatch`, `/fms/...`, `/production/...`, typos. So after login the user lands straight on Bhiwandi. `/submit-po/...` is a public page and is not affected. |
| `src/components/Sidebar.tsx` | Only the Bhiwandi item (with its late-steps badge), plus the user box and Sign Out. |
| `src/components/Topbar.tsx` | No "Search everywhere", Gmail sync pill, FMS switch or notification bell. Page title and the phone ☰ menu stay. |
| `src/components/Layout.tsx` | No app tour, no milestone confetti. |

The Bhiwandi page has no links into other modules (only the LR file link), so nothing to hide there.

## Changing who gets it

Add or remove the email in `BHIWANDI_ONLY_EMAILS`. The email must also be in
`BHIWANDI_VIEW_EMAILS` (and `BHIWANDI_ACT_EMAILS` if they should click steps) in
`src/lib/bhiwandiFlow.ts`.

Note: `bhiwandi@` is also `BHIWANDI_EMAIL` / `isReadOnlyUser` (view-only elsewhere in the app).
That flag is unchanged; the Bhiwandi page was already excluded from that lock.
