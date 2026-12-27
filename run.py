#!/usr/bin/env python3
# owns: cross-platform double-click launcher for the local editor
# edit for: Node discovery, server startup, browser opening, process cleanup

"""Launch translate-sync and open its browser window.

Usage: python run.py [--port N] [--no-browser]
Environment: PORT, TS_ROOT, NODE_BIN.
"""

import sys

# The launcher must never leave a __pycache__ folder in the translation tree.
sys.dont_write_bytecode = True

import os
import shutil
import signal
import subprocess
import time
import urllib.error
import urllib.request
import webbrowser

DEFAULT_PORT = 5173
HOST = "127.0.0.1"


def find_node():
	if os.environ.get("NODE_BIN"):
		return os.environ["NODE_BIN"]
	for name in ("node", "node.exe"):
		path = shutil.which(name)
		if path:
			return path
	return None


def is_server_ready(port):
	url = f"http://{HOST}:{port}/"
	try:
		with urllib.request.urlopen(url, timeout=0.25) as response:
			return response.status == 200
	except (urllib.error.URLError, ConnectionError, OSError):
		return False


def wait_for_server(proc, port):
	deadline = time.monotonic() + 8
	while time.monotonic() < deadline:
		if is_server_ready(port):
			return True
		if proc.poll() is not None:
			return False
		time.sleep(0.1)
	return False


def pause():
	if sys.stdin.isatty():
		input("Press Enter to exit.")


def stop_server(proc):
	if proc.poll() is not None:
		return
	proc.terminate()
	try:
		proc.wait(timeout=5)
	except subprocess.TimeoutExpired:
		proc.kill()
		proc.wait()


def handle_stop(signum, frame):
	raise KeyboardInterrupt


def main():
	if hasattr(sys.stdout, "reconfigure"):
		sys.stdout.reconfigure(line_buffering=True)
	args = sys.argv[1:]
	no_browser = "--no-browser" in args
	try:
		port = int(os.environ.get("PORT", DEFAULT_PORT))
		for index, arg in enumerate(args):
			if arg == "--port" and index + 1 < len(args):
				port = int(args[index + 1])
	except ValueError:
		print("The port must be a number.")
		pause()
		return

	node = find_node()
	if not node:
		print("Node.js was not found on PATH. Install Node.js or set NODE_BIN to the node executable.")
		pause()
		return

	here = os.path.dirname(os.path.abspath(__file__))
	env = dict(os.environ)
	env["PORT"] = str(port)
	if "TS_ROOT" not in env:
		env["TS_ROOT"] = here
	url = f"http://localhost:{port}/"

	if is_server_ready(port):
		print(f"translate-sync is already running at {url}")
		if not no_browser:
			webbrowser.open(url)
		return

	print(f"Starting translate-sync on port {port} (root={env['TS_ROOT']}) ...")
	popen_options = {}
	if os.name == "nt":
		popen_options["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
	else:
		popen_options["start_new_session"] = True
	proc = subprocess.Popen([node, "server.js"], cwd=here, env=env, **popen_options)
	for sig in (signal.SIGINT, signal.SIGTERM):
		try:
			signal.signal(sig, handle_stop)
		except (ValueError, OSError):
			pass
	try:
		if not wait_for_server(proc, port):
			print("The server did not start. Check that Node.js is installed and the port is free.")
			stop_server(proc)
			pause()
			return
		print(f"translate-sync is live at {url}")
		if not no_browser:
			webbrowser.open(url)
		print("Press Ctrl+C to stop the server and close this window.")
		proc.wait()
	except KeyboardInterrupt:
		print("\nStopping translate-sync ...")
	finally:
		stop_server(proc)


if __name__ == "__main__":
	main()
