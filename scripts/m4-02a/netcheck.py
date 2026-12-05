#!/usr/bin/env python3
"""M4-02a cross-network checks.

Read-only. Verifies the shared network aliases and bidirectional health between
the app container and the independent Swarm containers. No credentials are
sent: Swarm `/healthz` and app `/healthz` are public.
"""
from __future__ import annotations

import json
import subprocess
import sys
import urllib.error
import urllib.request

NETWORK = "wbnext-next-shared"
APP = "wbnext-m1-app-1"
SWARM = "wbnext-m1-swarm-peri-swarm-1"
NGINX = "wbnext-m1-swarm-nginx-1"
OLD = ["peri-swarm-peri-swarm-1", "peri-swarm-nginx-1", "peri-swarm-postgres-1"]


def sh(args: list[str]) -> tuple[int, str, str]:
    process = subprocess.run(args, capture_output=True, text=True, check=False)
    return process.returncode, process.stdout.strip(), process.stderr.strip()


def exec_http(container: str, url: str) -> dict:
    # app image ships wget; peri-swarm/nginx images ship curl.
    for command in (
        ["wget", "-qO-", "--timeout=5", url],
        ["curl", "-fsS", "--max-time", "5", url],
    ):
        code, out, err = sh(["docker", "exec", container, *command])
        if code == 0:
            return {"container": container, "url": url, "status": "ok", "body": out[:400]}
        last = err
    return {"container": container, "url": url, "status": "error", "detail": last[:200]}


def host_http(url: str) -> dict:
    try:
        with urllib.request.urlopen(url, timeout=5) as response:
            return {
                "url": url,
                "status": response.status,
                "body": response.read(600).decode("utf-8", "replace"),
            }
    except urllib.error.HTTPError as error:
        return {"url": url, "status": error.code, "body": error.read(400).decode("utf-8", "replace")}
    except Exception as error:  # noqa: BLE001
        return {"url": url, "status": None, "detail": type(error).__name__}


def network_view() -> dict:
    code, out, _ = sh(["docker", "network", "inspect", NETWORK])
    if code != 0:
        return {"exists": False}
    data = json.loads(out)[0]
    containers = {}
    for value in (data.get("Containers") or {}).values():
        name = value.get("Name")
        containers[name] = {
            "aliases": container_networks(name).get(NETWORK, []),
            "ip": value.get("IPv4Address"),
        }
    return {
        "exists": True,
        "id": data.get("Id"),
        "driver": data.get("Driver"),
        "internal": data.get("Internal"),
        "containers": containers,
    }


def container_networks(name: str) -> dict:
    code, out, _ = sh(["docker", "inspect", name, "--format", "{{json .NetworkSettings.Networks}}"])
    if code != 0:
        return {}
    return {
        network: sorted(set(value.get("Aliases") or []))
        for network, value in json.loads(out).items()
    }


def main() -> int:
    result = {
        "network": network_view(),
        "app_networks": container_networks(APP),
        "swarm_networks": container_networks(SWARM),
        "nginx_networks": container_networks(NGINX),
        "old_stack_networks": {name: container_networks(name) for name in OLD},
        "checks": [
            exec_http(APP, "http://swarm:8080/healthz"),
            exec_http(APP, "http://swarm-nginx/healthz"),
            exec_http(SWARM, "http://app:18090/healthz"),
            exec_http(NGINX, "http://app:18090/healthz"),
        ],
        "host": [
            host_http("http://127.0.0.1:18090/healthz"),
            host_http("http://127.0.0.1:18090/readyz"),
            host_http("http://127.0.0.1:18084/healthz"),
        ],
    }
    json.dump(result, sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
