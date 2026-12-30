# LNDg Arc — new core UI (Phase 1, arc-ui branch)

Self-use UI at `/ui/`, old UI untouched as fallback. Vanilla ES modules,
no build chain, no CDN.

## Pages
Dashboard, Channels (desktop table / phone cards, search/filter/sort,
multi-select bulk oRate), Channel detail/edit (fee policy + AR fields),
Rebalancing, Forwards, Balances + create invoice (expiry default 72h).

## Editing rules
- Explicit Save/Cancel bar listing old → new. Enter = Save, Esc = cancel
  current field, blur never saves, reverting to original clears dirty.
- No optimistic fee updates: API must confirm first. Failures keep the
  input and show the error for retry.
- Confirm dialog for bulk edits and fee cuts below 50% of current rate.
- Auto-refresh polls every 21s with keyed incremental DOM updates
  (scroll/focus/sort preserved); pauses while dirty/saving/tab hidden.

## Mock mode
`/ui/?mock=1` — invented fixture data, clearly bannered, writes are
simulated in-browser and never touch the network or a real node.

## Tests
```
python -m django test gui.tests.test_api --settings=gui.tests.settings
node --test gui/tests/ui.test.mjs
```
Django tests stub LND entirely; no cert/macaroon/node needed.

## Deploy (manual, later)
Copy changed files to the server checkout (or pull the branch), then
`systemctl restart uwsgi`. No DB migration. Static files are served from
`gui/static/ui/`; hard-refresh the browser once after deploy.
