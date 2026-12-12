# Spareloom

Share local Ollama inference with invited testers. The browser and operator communicate with managed Supabase over HTTPS. The pilot routes work to available Linux nodes by exact model name and digest. The chat supports streamed text, recent context, cancellation and simulated credit receipts.

## Join the closed pilot

**Tester:** request access on [the landing page](https://spareloom.netlify.app) (or ask the organizer), then sign in there with "I have an account" or directly in [the chat](https://spareloom.netlify.app/chat.html), select a model and send a prompt. The model menu shows matching online capacity. Keep **Hide personal data** on and avoid sensitive content: the operator's machine processes the prompt and recent context (see [Privacy](#privacy)). New chat starts a separate thread. Recent chats are listed in the sidebar after sign-in and are deleted, with their prompts and answers, 7 days after their last use (a new message or opening the chat). Expand Response details for usage and latency. Open Test credits in the sidebar for the balance and latest receipts.

**Operator:** request operator access on the landing page (accepting the confidentiality commitment) or ask for an invitation, start Ollama with at least one local chat model and install the Linux amd64 .deb from [Releases](https://github.com/j-c-fstk-dev/spareloom/releases/tag/operator-v0.2.0). Follow the [desktop setup](operator/RELEASE.md). One process serves one model and one request at a time. Different operators can serve different models. For failover tests, run the same model artifact on at least two separate installations.

## Upgrade the existing pilot

1. Drain old workers and allow outstanding requests to finish. Close all old desktop instances.
2. Run [migration 006](supabase/migrations/006_network_pilot.sql) once in the existing Supabase project's SQL Editor. New projects run all numbered migrations in order. Historical jobs remain readable to their owners. The previous singleton operator is enrolled into the network and existing testers receive test balances.
3. Deploy main to Netlify with SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY as build variables. netlify.toml sets the build and web directory. Refresh the site. Upgrade every worker to 0.2.0.
4. Create a confirmed email/password user per invited person under Authentication → Users. Keep public signups disabled. Use the user's actual UID in the applicable statements:

```sql
insert into spareloom.members(id) values ('TESTER_AUTH_UUID') on conflict do nothing;
insert into spareloom.operators(id) values ('OPERATOR_AUTH_UUID') on conflict do nothing;
```

### Self-service access requests (landing page)

The site root is a bilingual (EN / PT-BR) landing page with usage instructions and a sign-up form; the chat lives at `/chat.html`. Sign-up creates an Auth user plus a pending row in `spareloom.access_requests`. It grants nothing until an administrator approves it.

1. Run [migration 007](supabase/migrations/007_access_requests.sql) and [migration 009](supabase/migrations/009_operator_commitment.sql) once.
2. Under Authentication → Sign In / Providers, enable **Allow new users to sign up** and keep **Confirm email** on. Under URL Configuration, set the Site URL to the Netlify site and add `https://<site>/chat.html` to the redirect URLs. Consider enabling CAPTCHA protection against spam sign-ups.
3. Review and decide in the SQL Editor:

```sql
select email, name, wants_tester, wants_operator, hardware, note, created_at
  from spareloom.access_requests where status = 'pending' order by created_at;
select spareloom.approve('person@example.com');               -- grants the requested roles
select spareloom.approve('person@example.com', true, false);  -- tester only
select spareloom.decline('person@example.com');
```

Approval is per role. The operator role is granted only if the request accepted the operator commitment (`operator_terms_at` is set); otherwise `approve` grants the tester role and says so, and `spareloom.approve(email, null, true)` overrides it explicitly for operators you vetted another way; the chat tells signed-in users when their request is still pending. If sign-ups stay disabled, the form reports that sign-ups are closed and manual invitations keep working as below.

To retire an operator, set enabled=false on their spareloom.operators row. Nodes stop receiving work and disappear from the catalogue. A participant may have either or both roles. Use separate accounts during acceptance testing. For local web development, run `node web/configure.mjs` with the same public variables and `python3 -m http.server 5173 --directory web` (landing page at `/`, chat at `/chat.html`).

**CLI alternative:** export SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, OPERATOR_EMAIL, MODEL_ID and MODEL_BASE_URL (http://127.0.0.1:11434/v1 for Ollama). Run `python3 agent/worker.py` and enter the operator password. Standalone llama.cpp operators must additionally set MODEL_SHA256 to the hex digest of their model file. Routing identity is reported by invited hosts; the pilot does not provide hardware attestation.

## Privacy

Operators run the model, so their machine necessarily processes readable text; nothing on consumer hardware can fully prevent a determined operator from capturing it. The pilot reduces exposure instead:

- **Personal data hidden in the browser.** With *Hide personal data* on (the default), [web/redact.js](web/redact.js) replaces emails, phone numbers, CPF/CNPJ, card numbers (Luhn-checked), IPv4 addresses, CEPs and any text wrapped in `[[double brackets]]` with placeholders such as `[EMAIL_1]` before the prompt leaves the device. The same value keeps the same placeholder within a chat. Supabase and operators only store and see placeholders; the mapping lives in the tester's `localStorage` and restores the real values in their own view. Free-form names, addresses and context are not detected unless marked.
- **No identity to operators.** A claimed job carries only its ID, a lease ticket and the messages; never the tester's name, email or account ID.
- **No content in the operator app.** The desktop shows status, timing and credits only, and discards the worker's error output. The CLI worker prints no prompts.
- **Operator commitment.** Operators agree not to read, store, share or log prompts and answers, not to modify the software to capture them, and to keep Ollama debug logging off (`OLLAMA_DEBUG` unset; Ollama does not log prompts by default).
- **Retention.** Chats are deleted 7 days after last use.

Run the redaction tests with `node --test tests/web/*.test.mjs`.

## How test credits work

Each enrolled tester starts with 1,000 simulated credits. Each active request holds 100 credits. The final charge is one credit per started 100 input + output tokens, capped at 100 per request. For example, 60 input and 13 output tokens cost one test credit. The operator earns 0.8 and the platform share is 0.2. Failed, expired and cancelled requests cost zero. A completed result without both usage counts is complimentary. These are pilot parameters. Credits have no cash value or payout.

Receipts are immutable through client APIs and unique per job. Only the winning attempt settles. Availability is computed from the grant, current holds and finalized receipts. To top up a tester manually, increase test_grant on their members row. The figures are based on trusted pilot operators' model-reported usage; independent metering is a prerequisite for real billing.

## Routing and recovery

An idle online node atomically claims the oldest matching queued request. Active attempts receive a unique lease, renewed by heartbeat. A lost node is stale after 30 seconds. Queued work waits up to 60 seconds. If the node disappears or reports a generation failure before publishing text, another node with the same model and digest can claim one retry. After partial text is visible, interruption preserves the partial response and releases the hold. A stale worker cannot publish, complete or earn credit for a reassigned job. Cleanup runs on claims, submissions and result polling. Session heartbeats fence duplicate desktop instances. The browser may retry an uncertain submission with the same request ID.

Cancellation atomically invalidates the lease; the worker checks during streaming and on a three-second heartbeat, and closes the local inference connection. The model server controls how promptly it releases compute. New prompts include up to six completed exchanges of that chat within an 8,000-character input budget. First-text timing at the node includes model load; browser timing also includes network and polling.

## Before inviting a wider group

1. Register two nodes with the same artifact and connect two tester accounts. Send simultaneously. Each request should run once and produce a separate receipt.
2. Switch one node to a different model or digest. Confirm both choices appear and that messages reach the selected artifact.
3. Interrupt a worker before it publishes text. Watch the surviving node take the retry. Repeat after first text and check for a partial response and zero charge.
4. Cancel a long request. Confirm the local worker returns to Ready and that the next request succeeds. Compare the tester's balance with the operator's earnings.
5. Check the two-node test over separate home connections, including reconnect, Ollama startup latency and weak hardware. Share the app version, model name/digest prefix, request time and observed state with the organizer when reporting problems.

Run [migration 008](supabase/migrations/008_chat_history.sql) for chat history. Expired chats are purged whenever someone lists chats or sends a message, so no scheduler is needed; jobs sent by older clients without a chat are purged 7 days after creation. Receipts are kept.

Administrators can inspect spareloom.nodes, spareloom.jobs and spareloom.receipts with the SQL Editor. Keep the private schema out of the Data API's exposed schemas. Communicate your retention period. When pruning old jobs, filter to terminal rows; the separate receipts table preserves financial simulation totals.
