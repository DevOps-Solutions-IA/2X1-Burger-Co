#!/usr/bin/env python3
"""Reserve an explicit, owner-labelled Compose subnet on crowded test hosts.

Docker's default dynamic pools may be exhausted without the host running out
of private-address space. Pre-create the exact Compose _default network with
a checked CIDR; Compose reuses and removes it. Never prune existing networks.
"""
from __future__ import annotations

from datetime import datetime, timezone
import fcntl
import ipaddress
import json
from pathlib import Path
import secrets
import subprocess

BLOCK = ipaddress.ip_network("10.252.64.0/20")
LABEL_PROJECT = "com.docker.compose.project"
LABEL_NETWORK = "com.docker.compose.network"


def execute(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    p = subprocess.run(args, capture_output=True, text=True, check=False)
    if check and p.returncode:
        raise RuntimeError(f"{args[0]} command failed ({p.returncode}): {p.stderr[-450:]}")
    return p


def network_details(name: str) -> dict | None:
    r = execute("docker", "network", "inspect", name, check=False)
    if r.returncode:
        return None
    data = json.loads(r.stdout)
    return data[0] if len(data) == 1 else None


def unavailable_routes() -> list[ipaddress.IPv4Network]:
    result: list[ipaddress.IPv4Network] = []
    ids = execute("docker", "network", "ls", "-q").stdout.split()
    if ids:
        data = json.loads(execute("docker", "network", "inspect", *ids).stdout)
        for item in data:
            for config in item.get("IPAM", {}).get("Config") or []:
                cidr = config.get("Subnet")
                if cidr:
                    net = ipaddress.ip_network(cidr, strict=False)
                    if net.version == 4:
                        result.append(net)
    routes = json.loads(execute("ip", "-4", "-j", "route", "show").stdout)
    for item in routes:
        dst = item.get("dst", "")
        if dst and dst != "default":
            net = ipaddress.ip_network(dst, strict=False)
            if net.version == 4:
                result.append(net)
    return result


def free_candidate(blocked: list[ipaddress.IPv4Network]) -> list[ipaddress.IPv4Network]:
    return [net for net in BLOCK.subnets(new_prefix=28)
            if not any(net.overlaps(existing) for existing in blocked)]


def reserve(phase: str, env: dict[str, str], receipt_dir: Path) -> dict:
    if phase not in {"e2e", "recovery", "canary"}:
        raise RuntimeError("Only isolated release stages may reserve test networks")
    if phase == "canary":
        project = "inventory-fastfood-canary"
    else:
        run_id = "run-ci-" + datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S") + "-" + secrets.token_hex(3)
        project = "inventory-e2e-" + run_id
        env["EPHEMERAL_TEST_RUN_ID" if phase == "e2e" else "RECOVERY_RUN_ID"] = run_id
    name = project + "_default"
    lockpath = receipt_dir.parent / ".docker-test-network.lock"
    with lockpath.open("a+") as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        if network_details(name):
            raise RuntimeError(f"Refusing to reuse existing project network: {name}")
        candidates = free_candidate(unavailable_routes())
        if not candidates:
            raise RuntimeError("No isolated non-overlapping Docker bridge subnet available")
        failures = []
        for cidr in candidates:
            result = execute("docker", "network", "create",
                             "--driver", "bridge", "--subnet", str(cidr),
                             "--label", f"{LABEL_PROJECT}={project}",
                             "--label", f"{LABEL_NETWORK}=default",
                             name, check=False)
            if not result.returncode:
                return {"project": project, "name": name, "subnet": str(cidr)}
            failures.append(result.stderr[-160:])
        raise RuntimeError(f"Unable to reserve dedicated network: {failures[-1]}")


def release(reservation: dict) -> str:
    name = reservation["name"]
    item = network_details(name)
    if item is None:
        return "compose-removed"
    labels = item.get("Labels") or {}
    if labels.get(LABEL_PROJECT) != reservation["project"] or labels.get(LABEL_NETWORK) != "default":
        raise RuntimeError("Network ownership changed; refusing to delete")
    subnets = [x.get("Subnet") for x in (item.get("IPAM", {}).get("Config") or [])]
    if reservation["subnet"] not in subnets:
        raise RuntimeError("Network CIDR changed; refusing to delete")
    if item.get("Containers"):
        raise RuntimeError(f"Test network {name} still has attached containers; manual audit required")
    execute("docker", "network", "rm", name)
    return "orphan-removed-safely"
