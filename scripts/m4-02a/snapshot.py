#!/usr/bin/env python3
"""M4-02a topology snapshot.

Read-only. Collects container/network/health facts for the old and new stacks.
Never reads or prints container environment values, tokens or settings.
Run on the target host (needs the docker CLI).
"""
from __future__ import annotations

import json
import subprocess
import sys
import urllib.error
import urllib.request

PROJECTS = {
    "old": "peri-swarm",
    "app": "wbnext-m1",
    "swarm": "wbnext-m1-swarm",
}


def sh(args: list[str]) -> str:
    return subprocess.run(args, capture_output=True, text=True, check=True).stdout


def inspect(kind: str, ref: str) -> dict:
    return json.loads(sh(["docker", kind, "inspect", ref]))[0]


def container_summary(container_id: str) -> dict:
    data = inspect("container", container_id)
    config = data.get("Config") or {}
    state = data.get("State") or {}
    labels = config.get("Labels") or {}
    networks = {}
    for name, value in ((data.get("NetworkSettings") or {}).get("Networks") or {}).items():
        networks[name] = {
            "aliases": value.get("Aliases") or [],
            "ip": value.get("IPAddress"),
        }
    ports = []
    for private, bindings in ((data.get("NetworkSettings") or {}).get("Ports") or {}).items():
        for binding in bindings or []:
            ports.append(
                {
                    "private": private,
                    "host_ip": binding.get("HostIp"),
                    "host_port": binding.get("HostPort"),
                }
            )
    ports.sort(key=lambda item: (item["private"], item["host_port"] or ""))
    mounts = [
        {"name": mount.get("Name"), "destination": mount.get("Destination")}
        for mount in data.get("Mounts") or []
        if mount.get("Type") == "volume"
    ]
    return {
        "name": data.get("Name", "").lstrip("/"),
        "id": data.get("Id"),
        "image": config.get("Image"),
        "image_id": data.get("Image"),
        "project": labels.get("com.docker.compose.project"),
        "service": labels.get("com.docker.compose.service"),
        "config_hash": labels.get("com.docker.compose.config-hash"),
        "created": data.get("Created"),
        "started_at": state.get("StartedAt"),
        "status": state.get("Status"),
        "health": (state.get("Health") or {}).get("Status"),
        "ports": ports,
        "networks": networks,
        "volumes": mounts,
    }


def project_containers(project: str) -> list[dict]:
    ids = sh(
        [
            "docker",
            "ps",
            "-aq",
            "--filter",
            f"label=com.docker.compose.project={project}",
        ]
    ).split()
    return sorted((container_summary(item) for item in ids), key=lambda item: item["name"])


def machine_id(container_name: str) -> str | None:
    for path in ("/var/lib/peri-swarm/machine-id", "/etc/machine-id"):
        try:
            value = sh(["docker", "exec", container_name, "cat", path]).strip()
        except subprocess.CalledProcessError:
            continue
        if value:
            return value
    return None


def networks() -> list[dict]:
    result = []
    for line in sh(["docker", "network", "ls", "--format", "{{.Name}}"]).splitlines():
        if not line:
            continue
        data = inspect("network", line)
        result.append(
            {
                "name": data.get("Name"),
                "id": data.get("Id"),
                "driver": data.get("Driver"),
                "internal": data.get("Internal"),
                "containers": sorted(
                    value.get("Name") for value in (data.get("Containers") or {}).values()
                ),
            }
        )
    return sorted(result, key=lambda item: item["name"])


def http(url: str) -> dict:
    try:
        with urllib.request.urlopen(url, timeout=5) as response:
            body = response.read(400).decode("utf-8", "replace")
            return {"url": url, "status": response.status, "body": body}
    except urllib.error.HTTPError as error:
        return {"url": url, "status": error.code, "body": error.read(400).decode("utf-8", "replace")}
    except Exception as error:  # noqa: BLE001 - report the failure class only
        return {"url": url, "status": None, "error": type(error).__name__}


def main() -> int:
    result = {
        "projects": {key: project_containers(project) for key, project in PROJECTS.items()},
        "networks": networks(),
        "machine_id": {
            "old": machine_id("peri-swarm-peri-swarm-1"),
            "new": machine_id("wbnext-m1-swarm-peri-swarm-1"),
        },
        "health": [
            http("http://127.0.0.1:18090/healthz"),
            http("http://127.0.0.1:18090/readyz"),
            http("http://127.0.0.1:18084/healthz"),
        ],
    }
    json.dump(result, sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
