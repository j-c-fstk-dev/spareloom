"""Run the single-node pilot worker with Python 3.10+."""
import getpass
import json
import os
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen


def post(url, body, headers=None, timeout=12):
    data = json.dumps(body).encode()
    req = Request(url, data, {"Content-Type": "application/json", **(headers or {})})
    with urlopen(req, timeout=timeout) as response:
        raw = response.read()
    return json.loads(raw) if raw.strip() else None


def generate(endpoint, model, messages, publish, counts):
    payload = {"model": model, "messages": messages, "stream_options": {"include_usage": True},
               "max_tokens": 384, "stream": True}
    request = Request(endpoint + "/chat/completions", json.dumps(payload).encode(),
                      {"Content-Type": "application/json", "Accept": "text/event-stream"})
    started = time.monotonic()
    last_text = started
    published = None
    answer = ""
    with urlopen(request, timeout=150) as response:
        for line in response:
            now = time.monotonic()
            if now - last_text > 150:
                raise TimeoutError("Model produced no new text for 150 seconds")
            if now - started > 15 * 60:
                raise TimeoutError("Generation deadline reached")
            if not line.startswith(b"data:"):
                continue
            data = line[5:].strip()
            if data == b"[DONE]":
                if answer.strip():
                    return answer
                break
            chunk = json.loads(data)
            if "error" in chunk:
                raise ValueError("Model stream failed")
            usage = chunk.get("usage")
            if isinstance(usage, dict):
                for field in ("prompt_tokens", "completion_tokens"):
                    value = usage.get(field)
                    if type(value) is int and 0 <= value <= 2147483647:
                        counts[field] = value
            choices = chunk.get("choices", [])
            if not choices:
                continue
            delta = choices[0].get("delta", {}).get("content")
            if not delta:
                continue
            last_text = now
            answer += delta
            if len(answer) > 64000:
                raise ValueError("Response too large")
            if published is None or now - published >= 1.5:
                publish(answer)
                published = time.monotonic()
    raise ValueError("Incomplete model stream")


def check_model(endpoint, model):
    with urlopen(endpoint + "/models", timeout=8) as response:
        models = json.load(response)["data"]
    if not any(item["id"] == model for item in models):
        raise SystemExit("MODEL_ID is missing from the local /models response.")


def work(session, endpoint, model, draining=None, report=None):
    def rpc(name, body=None):
        return post(session[0] + "/rest/v1/rpc/pilot_" + name, body or {}, session[1])

    def heartbeat(stop):
        while not stop.wait(5):
            try:
                rpc("heartbeat")
            except (OSError, ValueError):
                print("Heartbeat delayed.", flush=True)

    while draining is None or not draining.is_set():
        check_model(endpoint, model)
        task = rpc("claim_turn")
        if not task:
            if draining is None:
                time.sleep(3)
            else:
                draining.wait(3)
            continue
        if report:
            report("generating")
        counts = {}
        first = True
        stop = threading.Event()
        pulse = threading.Thread(target=heartbeat, args=(stop,), daemon=True)
        pulse.start()
        try:
            try:
                def publish(text):
                    nonlocal first
                    if first and report:
                        report("first_text")
                        first = False
                    # A missed snapshot is superseded by the next one or the final answer.
                    try:
                        rpc("progress", {"request_id": task["id"], "partial_text": text})
                    except (OSError, ValueError):
                        print("Partial response update unavailable.", flush=True)

                result = generate(endpoint, model, task["messages"], publish, counts)
            except TimeoutError as error:
                print(f"Model generation timed out: {error}", flush=True)
                result = None
            except (OSError, ValueError, KeyError, IndexError, TypeError):
                print("Local inference failed. Check the model server.", flush=True)
                result = None
            rpc("finish_turn", {"request_id": task["id"], "result_text": result,
                                "input_count": counts.get("prompt_tokens"),
                                "output_count": counts.get("completion_tokens")})
            if report:
                report("completed" if result is not None else "failed")
        finally:
            stop.set()
            pulse.join()


def main():
    url = os.environ["SUPABASE_URL"].rstrip("/")
    key = os.environ["SUPABASE_PUBLISHABLE_KEY"]
    model = os.environ["MODEL_ID"]
    endpoint = os.getenv("MODEL_BASE_URL", "http://127.0.0.1:8080/v1").rstrip("/")
    if urlsplit(endpoint).hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise SystemExit("MODEL_BASE_URL must point to a loopback address.")
    credentials = {"email": os.environ["OPERATOR_EMAIL"], "password": os.environ.get("OPERATOR_PASSWORD") or getpass.getpass("Operator password: ")}
    print("Connecting to the pilot. Press Ctrl+C to stop.", flush=True)
    while True:
        try:
            auth = post(url + "/auth/v1/token?grant_type=password", credentials, {"apikey": key})
            work((url, {"apikey": key, "Authorization": "Bearer " + auth["access_token"]}), endpoint, model)
        except HTTPError as error:
            print(f"HTTP {error.code}. Check operator access and service status. Retrying in 10s.", flush=True)
        except (URLError, TimeoutError, ConnectionError):
            print("Service unreachable. Retrying in 10s.", flush=True)
        time.sleep(10)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
