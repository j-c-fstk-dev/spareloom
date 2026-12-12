import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "agent"))
import worker


class Server(BaseHTTPRequestHandler):
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.messages = data["messages"]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        self.wfile.write(b'data: {"choices":[{"delta":{"content":"hello"}}]}\n')
        self.wfile.flush()
        self.server.pause.wait(5)
        try:
            self.wfile.write(b'data: {"usage":{"prompt_tokens":12,"completion_tokens":1},"choices":[]}\ndata: [DONE]\n')
        except OSError:
            pass

    def log_message(self, *args):
        pass


class NetworkStream(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Server)
        self.server.pause = threading.Event()
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = f"http://127.0.0.1:{self.server.server_port}/v1"
        self.messages = [{"role": "user", "content": "hi"}]

    def tearDown(self):
        self.server.pause.set()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def test_usage_and_delivery(self):
        self.server.pause.set()
        counts = {}
        self.assertEqual(worker.generate(self.url, "test", self.messages, lambda _: None, counts, worker.StreamControl()), "hello")
        self.assertEqual(counts, {"prompt_tokens": 12, "completion_tokens": 1})
        self.assertEqual(self.server.messages, self.messages)

    def test_stop_while_model_waits(self):
        control = worker.StreamControl()
        reached = threading.Event()
        with ThreadPoolExecutor(1) as pool:
            f = pool.submit(worker.generate, self.url, "test", self.messages, lambda _: reached.set(), {}, control)
            self.assertTrue(reached.wait(2))
            control.stop()
            with self.assertRaises((ValueError, OSError, worker.LostLease)):
                f.result(timeout=2)
