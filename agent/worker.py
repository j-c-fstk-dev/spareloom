"""Run the network pilot worker with Python 3.10+."""
import getpass
import http.client
import socket
import uuid
from pathlib import Path
from contextlib import contextmanager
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


class LostLease(Exception):
    """The tester cancelled or the server reassigned the job."""


class StreamControl:
    def __init__(self):
        self.lock = threading.Lock()
        self.sock = None
        self.stopped = False

    def stop(self):
        with self.lock:
            self.stopped = True
            if self.sock:
                try:
                    self.sock.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass

    @contextmanager
    def open(self, request, timeout):
        url = urlsplit(request.full_url)
        cls = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
        conn = cls(url.hostname, url.port, timeout=timeout)
        try:
            conn.connect()
            with self.lock:
                if self.stopped:
                    raise LostLease()
                self.sock = conn.sock
            conn.request("POST", url.path, request.data, dict(request.header_items()))
            with conn.getresponse() as response:
                if response.status >= 400:
                    raise ValueError("Model rejected the request")
                yield response
        finally:
            with self.lock:
                self.sock = None
            conn.close()


def generate(endpoint, model, messages, publish, counts, control):
    payload = {"model": model, "messages": messages, "stream_options": {"include_usage": True},
               "max_tokens": 384, "stream": True}
    request = Request(endpoint + "/chat/completions", json.dumps(payload).encode(),
                      {"Content-Type": "application/json", "Accept": "text/event-stream"})
    started = time.monotonic()
    last_text = started
    published = None
    answer = ""
    with control.open(request, timeout=150) as response:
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


def ollama_digest(endpoint, model):
    origin = endpoint.rsplit("/v1", 1)[0]
    with urlopen(origin + "/api/tags", timeout=8) as response:
        tags = json.load(response)["models"]
    for tag in tags:
        if model in (tag.get("name"), tag.get("model")):
            return tag["digest"].removeprefix("sha256:")
    raise ValueError("Selected Ollama tag is unavailable")


def device_id():
    # Boot-independent Linux installation identity; no host identifier is sent as plaintext.
    machine = Path("/etc/machine-id").read_text().strip()
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "spareloom/" + machine + "/" + str(os.getuid())))


def work(session, endpoint, model, draining=None, report=None, digest=None):
    draining = draining or threading.Event()
    device = device_id()
    identity = {"device": device, "session_key": str(uuid.uuid4())}
    fingerprint = digest or ollama_digest(endpoint, model)

    def rpc(name, body=None):
        return post(session[0] + "/rest/v1/rpc/net_" + name, body or {}, session[1])

    def emit(state, **values):
        if report:
            report(state, **values)

    rpc("register", {**identity, "model_name": model, "digest": fingerprint})
    try:
        emit("ready", earnings=rpc("earnings"))
        while not draining.is_set():
            check_model(endpoint, model)
            if not digest and ollama_digest(endpoint, model) != fingerprint:
                raise ValueError("Model changed. Reconnect the operator.")
            task = rpc("claim", identity)
            if not task:
                draining.wait(3)
                continue
            lease = {**identity, "request_id": task["id"], "ticket": task["ticket"]}
            control = StreamControl()
            stop = threading.Event()

            def tick(text=None):
                return rpc("tick", {**lease, "partial_text": text, "accepting": not draining.is_set()})

            def heartbeat():
                last_ok = time.monotonic()
                while not stop.wait(3):
                    try:
                        if not tick():
                            control.stop()
                            return
                        last_ok = time.monotonic()
                    except (OSError, ValueError):
                        if time.monotonic() - last_ok >= 25:
                            control.stop()
                            return

            first = True

            def publish(text):
                nonlocal first
                if first:
                    emit("first_text")
                    first = False
                try:
                    if not tick(text):
                        raise LostLease()
                except (OSError, ValueError):
                    pass  # A later cumulative snapshot can recover the missed update.

            counts = {}
            emit("generating")
            pulse = threading.Thread(target=heartbeat, daemon=True)
            pulse.start()
            try:
                try:
                    result = generate(endpoint, model, task["messages"], publish, counts, control)
                except (OSError, ValueError, KeyError, TypeError, IndexError, LostLease, http.client.HTTPException):
                    result = None
                settlement = {**lease, "result_text": result,
                              "input_count": counts.get("prompt_tokens"),
                              "output_count": counts.get("completion_tokens")}
                try:
                    receipt = rpc("finish", settlement)
                except (URLError, TimeoutError, ConnectionError):
                    # The commit may have succeeded before its response was lost.
                    time.sleep(1)
                    receipt = rpc("finish", settlement)
                emit("completed" if receipt else "failed", earned=(receipt or {}).get("earned", 0))
            finally:
                stop.set()
                pulse.join()
    finally:
        try:
            rpc("offline", identity)
        except (OSError, ValueError):
            pass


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
