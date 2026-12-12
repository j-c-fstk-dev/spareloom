# Spareloom

A community-powered inference platform for open-weight models. The first milestone connects a browser to one invited operator's local model over outbound HTTPS. The web app is static. Supabase hosts authentication and the request queue. Run the worker on the machine that runs inference.

## Try the single-node pilot

You need a Supabase project, Python 3.10+, Node.js 18+ for web configuration, and a local llama.cpp server with a compatible GGUF model. Use public or fictional prompts. The operator can read the request. Prompts and answers are stored in the project's private jobs table until deleted. Pilot usage is free.

### 1. Set up Supabase

In the SQL Editor, run [the migration](supabase/migrations/001_pilot.sql) once in a fresh project. Then run [002_response_progress.sql](supabase/migrations/002_response_progress.sql). Next apply [003_cpu_stream_deadline.sql](supabase/migrations/003_cpu_stream_deadline.sql). Existing pilots should apply only missing migrations in order, redeploy the web app and restart the updated worker. In Authentication → Users, create two confirmed email/password accounts, one for the tester and a separate one for the operator. Disable public signups for the closed pilot. Copy the two user IDs. Replace the placeholders before running:

```sql
insert into spareloom.members (id) values ('TESTER_AUTH_UUID');
insert into spareloom.node (owner_id, model) values ('OPERATOR_AUTH_UUID', 'pilot-model');
```

Only enrolled testers can submit requests. Only the configured operator can claim or finish them. The public status endpoint exposes the model alias and availability. Job contents can be read by the requesting account and by the operator during processing.

### 2. Start local inference

Install a llama.cpp build for your operating system and GPU. Download a model licensed for your intended use and record its revision and quantization. Use the same alias as the node registration:

```sh
llama-server -m /path/to/model.gguf --alias pilot-model --host 127.0.0.1 --port 8080 -ngl 99 -c 4096
```

Check GPU offload in the server output. Reduce offloaded layers if VRAM is insufficient. Fetch the model list from the same computer:

```sh
curl http://127.0.0.1:8080/v1/models
```

### 3. Start the worker

From the repository root in a second Bash terminal:

```sh
export SUPABASE_URL='https://YOUR_PROJECT.supabase.co'
export SUPABASE_PUBLISHABLE_KEY='sb_publishable_...'
export MODEL_ID='pilot-model'
export OPERATOR_EMAIL='operator@example.com'
read -rsp 'Operator password: ' OPERATOR_PASSWORD && echo
export OPERATOR_PASSWORD
python3 agent/worker.py
```

The worker checks model availability and asks for one job every three seconds while idle. During generation it sends a heartbeat every five seconds. Ctrl+C stops it. After twenty seconds without a heartbeat the node counts as offline. An unfinished request expires. Run a single worker process for this pilot.

### 4. Open the workspace

For Netlify, import the repository, set **SUPABASE_URL** and **SUPABASE_PUBLISHABLE_KEY** as build environment variables, then deploy. The included netlify.toml sets the build command and publish directory. Both values become public browser configuration. Keep the operator password, model configuration and all privileged keys off the web host.

For local development, use the same two public environment variables:

```sh
node web/configure.mjs
python3 -m http.server 5173 --bind 127.0.0.1 --directory web
```

Open http://localhost:5173 and sign in with the tester account. For the phone test use the HTTPS Netlify URL over cellular data.

### Acceptance run

1. Check that the exact registered model is online. Ask the model to write a two-sentence greeting. Observe the queue, generation status and complete response.
2. Stop the worker. Within roughly 30 seconds the browser should show the node as offline and disable sending. Restart the worker and send again.
3. Stop the worker during generation. The request should expire within three minutes of the last saved progress (or claim). Another request can then be submitted.
4. Test a second tester account. Its result lookup for the first tester's request must return null. A tester calling the worker claim endpoint must receive an error.
5. Record GPU, VRAM, model revision, quantization, context, input length and elapsed time for the same prompt across machines. Verify GPU performance on real hardware.

Apply [005_chat_context_usage.sql](supabase/migrations/005_chat_context_usage.sql) and upgrade to Operator 0.1.1 for multi-turn requests. The agent reads OpenAI-compatible SSE from the model server, publishes cumulative partial answers at most once per 1.5 seconds, and finalizes the full response. The browser polls the private result and displays elapsed time from submit to first visible text and completion. Ctrl+Enter sends. Enter inserts a newline. The sidebar lists chats opened in this tab. New chat starts a separate view. Each chat links to its last completed reply. The operator sends up to six previous complete exchanges within an 8,000-character input budget including the new prompt. Model context limits may truncate this further. Response details show exchanges sent and runtime-reported input/output token counts when available. Completed turn timings are under Response details. Login tokens and the visible thread live in tab memory. Reload or sign out clears the screen. Sign in again when a session expires. Queue waiting time is limited to one minute; each growing partial response renews a three-minute lease, up to 16 minutes from submission. The worker allows 15 minutes of generation, with a 150-second idle timeout. A failed request retains its last saved partial response. Schedule deletion according to the retention period communicated to participants. For example, run the following daily if the pilot adopts a one-day retention window:

```sql
delete from spareloom.jobs where created_at < now() - interval '1 day';
```

## Roadmap

1. Validate the same licensed model on real GPUs and complete the first cellular chat.
2. Add conversation context and cancellation.
3. Add a second node, model-version matching, routing and failover.
4. Exercise metering and operator earnings with test credits.
5. Run a closed pilot and measure cost per completed task and earnings per available hour.
6. Introduce paid credits and reconciled operator payouts after pilot economics and regional payment requirements are validated.

## Linux operator app

Download the amd64 .deb from [GitHub Releases](https://github.com/j-c-fstk-dev/spareloom/releases). The Rust/Tauri desktop app bundles the Python worker and discovers installed local Ollama models. Existing pilots also apply [migration 004](supabase/migrations/004_operator_model.sql) before connecting through the app. Follow the [operator installation and first-run instructions](operator/RELEASE.md). To build, use the dependencies and packaging command in the Linux operator release workflow. Bump the version before publishing a new installer.
