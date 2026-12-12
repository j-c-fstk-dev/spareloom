"""Private JSON-lines interface between the desktop process and the pilot worker."""
import json
import re
import sys
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.request import urlopen

import worker

CONFIG = "https://spareloom.netlify.app/config.json"
OLLAMA = "http://127.0.0.1:11434/v1"


def event(state, **data):
    print(json.dumps({"state": state, **data}), flush=True)


def read_json(url):
    with urlopen(url, timeout=10) as res:
        return json.load(res)


def models():
    return [item["id"] for item in read_json(OLLAMA + "/models")["data"]]


def run():
    command = json.loads(input())
    if command["action"] == "models":
        event("models", models=models())
        return
    model = command["model"]
    if model not in models():
        raise ValueError("Refresh the model list and select an installed model.")
    draining = threading.Event()

    def monitor_input():
        sys.stdin.readline()  # A drain command or a closed parent pipe.
        draining.set()

    threading.Thread(target=monitor_input, daemon=True).start()
    config = read_json(CONFIG)
    url, key = config["url"], config["key"]
    if not re.fullmatch(r"https://[a-z0-9-]+\.supabase\.co", url) or not key.startswith("sb_publishable_"):
        raise ValueError("The workspace configuration is invalid.")
    credentials = {"email": command["email"], "password": command["password"]}
    while not draining.is_set():
        auth = worker.post(url + "/auth/v1/token?grant_type=password", credentials, {"apikey": key})
        headers = {"apikey": key, "Authorization": "Bearer " + auth["access_token"]}
        started = None
        first = None

        def report(state, **values):
            nonlocal started, first
            now = time.monotonic()
            if state == "generating":
                started, first = now, None
            if state == "first_text":
                first = round(now - started, 1)
            event(state, elapsed=round(now - started, 1) if started else 0, first=first, **values)

        try:
            worker.work((url, headers), OLLAMA, model, draining, report)
        except HTTPError as error:
            if error.code != 401 and error.code < 500:
                raise
            event("connecting")
            draining.wait(5)
        except (URLError, TimeoutError, ConnectionError):
            event("connecting")
            draining.wait(5)


if __name__ == "__main__":
    try:
        run()
    except HTTPError as error:
        try:
            detail = json.load(error)
        except (ValueError, OSError):
            detail = {}
        reason = detail.get("msg") or detail.get("message") or ""
        if "credentials" in reason.lower():
            message = "Check the operator email and password."
        elif "Operator invitation required" in reason:
            message = "This account needs an operator invitation."
        elif "Device session already active" in reason:
            message = "This machine already has an active session. Stop it or retry after 30 seconds."
        elif error.code == 404:
            message = "Check the workspace configuration and migration 006."
        else:
            message = f"Service returned HTTP {error.code}. Check account and workspace setup."
        event("error", message=message)
    except (URLError, TimeoutError, ConnectionError):
        event("error", message="Service unreachable. Check local Ollama and your internet connection.")
    except (KeyError, ValueError, SystemExit):
        event("error", message="Check the workspace configuration and installed Ollama model.")
