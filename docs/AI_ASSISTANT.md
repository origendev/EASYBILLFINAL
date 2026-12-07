# EasyBILL AI Assistant

A floating chat button (every page) and an **AI Assistant** page (sidebar, right after Operations & Loyalty) share one conversation and one backend call.

## Architecture

```
Browser (js/assistant.js)                Supabase Edge Function ai-assistant             AI provider
 chat text + page id + business id  -->  1. verify the user's session
 (no role, no business data)             2. read the user's role from business_members
                                         3. give the model only the tools allowed for that role
                                         4. run read-only tools with the user's own JWT (RLS applies)  -->  Anthropic Messages API
 answer text  <--------------------------5. return the answer
```

- The AI key lives only in the function's secrets. The service-role key is not used.
- The assistant is read-only. There are no write tools.
- Role is never taken from the browser. Tools are filtered per role in `supabase/functions/ai-assistant/policy.mjs`, and database Row Level Security is a second layer.
- Application knowledge (what each page, button and form does) is in `supabase/functions/ai-assistant/knowledge.mjs`, written from the source. Update it when screens change.
- Live data tools are in `tools.mjs`: sales summary, top products, stock alerts, product/customer search, loyalty, returns, shifts (Employees see their own only), and owner/manager-only profit, suppliers, purchases, staff and activity log.

## Setup (required before the chatbot answers)

1. Get an Anthropic API key and set secrets (never in the app or ZIP):
   ```
   supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
   supabase secrets set AI_MODEL=claude-sonnet-5-5      # optional, this is the default
   supabase secrets set ALLOWED_ORIGINS=https://your-production-origin   # optional: ADDS to the built-in local origins
   ```
2. Deploy: `supabase functions deploy ai-assistant` (re-run it after ANY change to files in `supabase/functions/ai-assistant/`; editing the ZIP does not change the live function). If the CLI says the project is not linked: `supabase login` then `supabase link --project-ref fuzcxdizmpfizpninbdq`.
3. Apply the existing migrations (`20261016_stage1_10_additive.sql` etc.). No database changes are needed for the assistant.

Until then the chat shows a clear "AI service is not configured / not deployed" message.

## Who can ask what

| Topic | Owner / Manager | Employee (cashier) |
|---|---|---|
| How-to questions about any page | Yes | Yes (Settings/staff/import topics answered as owner-only) |
| Sales totals, top products, stock alerts, products, customers, loyalty rules/balance, returns | Yes | Yes (matches Sales Reports and Stocks, which Employees can open) |
| Cashier shifts | All | Own only |
| Profit / cost, suppliers, purchases, staff, activity log | Yes | No |

To make Employees stricter (for example hide sales totals), change the `roles` of a tool in `policy.mjs`.

## Known limits

- Expenses are stored on the device, not the cloud, so the assistant's profit is gross profit (net sales minus cost of goods) and says so.
- The rate limit (20 messages/minute/user) is per function instance. Set a spend limit with your AI provider for a hard cap.
- Conversation history is kept in the browser tab (sessionStorage) per user and business; it is not stored on a server.

## Tests

`npm test` includes `tests/assistant.test.cjs` (permission gating, input validation, date and stock/sales maths against a fake database). These do not call the AI provider or a real Supabase project.

## Troubleshooting "the AI service did not answer" / "could not reach"

Open DevTools (F12 in the desktop app) -> Console. Every failed call logs `[EasyBILL AI] ai-assistant call failed:` with the error kind, HTTP status and the function's error code. What the chat shows now maps to the real cause:

| Chat message | Real cause | Fix |
|---|---|---|
| "did not answer ... not deployed ... ALLOWED_ORIGINS" (kind `FunctionsFetchError`, status null) | No response reached the browser: function not deployed (Supabase's 404 has no CORS headers, so the browser hides it), offline, or CORS rejected | `supabase functions deploy ai-assistant`; make sure `ALLOWED_ORIGINS` (if you set it) includes `http://127.0.0.1:5501` (the desktop app's address) |
| "not deployed yet" (404) | Function missing from this project | Deploy it |
| "failed to start or crashed (HTTP 5xx)" | Function crashed or failed to boot | Supabase dashboard -> Edge Functions -> ai-assistant -> Logs |
| "not configured ... ANTHROPIC_API_KEY" | Secret missing or rejected | `supabase secrets set ANTHROPIC_API_KEY=...` |
| "session expired or was rejected" (401) | Stale login, or gateway JWT check failing | Sign out/in; if it persists deploy with `--no-verify-jwt` (the function verifies the user itself) |

### CORS / "preflight ... does not have HTTP ok status"
- The function answers `OPTIONS` with HTTP 200 first, before any authentication. Built-in allowed origins (always on): `http://127.0.0.1:5500`, `http://localhost:5500`, `http://127.0.0.1:5501`, `http://localhost:5501`. `ALLOWED_ORIGINS` adds more and never removes these. Disallowed origins get no `Access-Control-Allow-Origin` header.
- A preflight that is *not* HTTP 200 did not come from this code: the function is not deployed (404) or fails to start (5xx). Check with:
  `curl -i -X OPTIONS -H "Origin: http://127.0.0.1:5500" -H "Access-Control-Request-Method: POST" -H "Access-Control-Request-Headers: authorization,apikey,content-type,x-client-info" https://fuzcxdizmpfizpninbdq.supabase.co/functions/v1/ai-assistant`
  Expect `HTTP/2 200` and `access-control-allow-origin: http://127.0.0.1:5500`.
