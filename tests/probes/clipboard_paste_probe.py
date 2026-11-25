#!/usr/bin/env python3
"""Real PTY Kitty paste event probe: enable mode 5522 and capture one event."""
import os
import select
import sys
import time
import tty

fd = sys.stdin.fileno()
tty.setraw(fd)
os.write(sys.stdout.fileno(), b"\x1b[?5522hPASTE_READY\r\n")
data = bytearray()
deadline = time.monotonic() + 4
while time.monotonic() < deadline:
    wait = deadline - time.monotonic()
    if wait <= 0 or not select.select([sys.stdin], [], [], wait)[0]:
        break
    chunk = os.read(fd, 4096)
    if not chunk:
        break
    data.extend(chunk)
    if b"status=DONE" in data:
        break
# Keep each physical line short enough for the PTY so the grid does not wrap
# a hex line into unrelated rows.
encoded = data.hex()
print("PASTE_EVENT_HEX=", flush=True)
for at in range(0, len(encoded), 100):
    print(encoded[at : at + 100], flush=True)
print("PASTE_EVENT_END", flush=True)
