"""Run the single-node pilot worker with Python 3.10+."""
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


def generate(endpoint, model, prompt):
    response = post(endpoint + "/chat/completions", {
        "model": model, "messages": [{"role": "user", "content": prompt}],
        "max_tokens": 384, "stream": False,
    }, timeout=135)
    answer = response["choices"][0]["message"]["content"]
    if not isinstance(answer, str) or not answer.strip() or len(answer) > 64000:
        raise ValueError("Invalid model response")
    return answer


def check_model(endpoint, model):
    with urlopen(endpoint + "/models", timeout=8) as response:
        models = json.load(response)["data"]
    if not any(item["id"] == model for item in models):
        raise SystemExit("MODEL_ID is missing from the local /models response.")


def work(session, endpoint, model):
    def rpc(name, body=None):
        return post(session[0] + "/rest/v1/rpc/pilot_" + name, body or {}, session[1])

    def heartbeat(stop):
        while not stop.wait(5):
            try:
                rpc("heartbeat")
            except (OSError, ValueError):
                print("Heartbeat delayed.", flush=True)

    while True:
        check_model(endpoint, model)
        task = rpc("claim")
        if not task:
            time.sleep(3)
            continue
        stop = threading.Event()
        pulse = threading.Thread(target=heartbeat, args=(stop,), daemon=True)
        pulse.start()
        try:
            try:
                result = generate(endpoint, model, task["prompt"])
            except (OSError, ValueError, KeyError, IndexError, TypeError):
                print("Local inference failed. Check the model server.", flush=True)
                result = None
            rpc("finish", {"request_id": task["id"], "result_text": result})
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
    credentials = {"email": os.environ["OPERATOR_EMAIL"], "password": os.environ["OPERATOR_PASSWORD"]}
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
