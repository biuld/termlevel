#!/usr/bin/env python3
"""Real PTY OSC 72 probe: enable drops, request the dropped URI list."""
import os
import select
import sys
import time
import tty

fd = sys.stdin.fileno()
tty.setraw(fd)


def read_until(marker: bytes, timeout: float = 4.0) -> bytes:
    data = bytearray()
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        wait = deadline - time.monotonic()
        if wait <= 0 or not select.select([sys.stdin], [], [], wait)[0]:
            break
        chunk = os.read(fd, 4096)
        if not chunk:
            break
        data.extend(chunk)
        if marker in data:
            break
    return bytes(data)


os.write(
    sys.stdout.fileno(), b"\x1b]72;t=a;text/uri-list\x1b\\DND_READY\r\n"
)
move = read_until(b"t=M")
print(f"DND_MOVE_HEX={move.hex()}", flush=True)
os.write(sys.stdout.fileno(), b"\x1b]72;t=r:x=1\x1b\\")
data = read_until(b"m=0")
print(f"DND_DATA_HEX={data.hex()}", flush=True)
os.write(sys.stdout.fileno(), b"\x1b]72;t=r:o=1\x1b\\")
print("DND_DONE", flush=True)
