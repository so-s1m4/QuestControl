"""Outbound transport for the existing QuestControl ARVI proxy. No listening LAN ports."""
import ipaddress
import os
import re
import sys
from pathlib import Path


def command(folder):
    config = Path(folder)
    destination = (config / "destination").read_text().strip()
    if not re.fullmatch(r"[a-z_][a-z0-9_-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*", destination):
        raise ValueError("Expected user@server")
    stations = (config / "stations").read_text().split()
    if len(set(stations)) != len(stations) or len(stations) > 8:
        raise ValueError("Expected up to eight distinct station addresses")
    allowed = []
    for address in stations:
        if ipaddress.ip_address(address) not in ipaddress.ip_network("192.168.31.0/24") or address.split(".")[-1] in ("0","1","131","255"):
            raise ValueError("Invalid station address")
        allowed.extend(f"{address}:{port}" for port in (1717, 6101, 22031, 22035))
    args = ["/usr/bin/ssh", "-F", "/dev/null", "-NT", "-i", str(config/"identity"),
            "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
            "-o", f"UserKnownHostsFile={config/'known_hosts'}", "-o", "UpdateHostKeys=no",
            "-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=10",
            "-o", "ServerAliveInterval=20", "-o", "ServerAliveCountMax=3",
            "-R", "127.0.0.1:6101:192.168.31.56:6101"]
    if allowed:
        args.extend(["-o", "PermitRemoteOpen="+" ".join(allowed), "-R", "127.0.0.1:1080"])
    return [*args, destination]


if __name__ == "__main__":
    args = command("/etc/quest-vr")
    if sys.argv[1:] == ["--check"]:
        args.insert(1, "-G")
    elif sys.argv[1:]:
        raise SystemExit("Unexpected arguments")
    os.execv(args[0], args)
