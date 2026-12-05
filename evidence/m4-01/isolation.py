import json
import subprocess


def run(*args):
    return subprocess.check_output(args, text=True).strip()


def containers(prefix):
    names = [
        n
        for n in run("docker", "ps", "-a", "--format", "{{.Names}}").splitlines()
        if n.startswith(prefix)
    ]
    out = []
    for name in sorted(names):
        info = json.loads(run("docker", "inspect", name))[0]
        ports = []
        for container_port, bindings in (
            info.get("NetworkSettings", {}).get("Ports") or {}
        ).items():
            for binding in bindings or []:
                ports.append(
                    "{}:{}->{}".format(
                        binding.get("HostIp"), binding.get("HostPort"), container_port
                    )
                )
        out.append(
            {
                "name": name,
                "id": info["Id"][:12],
                "image": info["Config"]["Image"],
                "project": (info["Config"].get("Labels") or {}).get(
                    "com.docker.compose.project"
                ),
                "created": info["Created"],
                "started_at": info.get("State", {}).get("StartedAt"),
                "status": info.get("State", {}).get("Status"),
                "health": (info.get("State", {}).get("Health") or {}).get("Status"),
                "ports": sorted(ports),
            }
        )
    return out


def volumes(prefix):
    return sorted(
        v
        for v in run("docker", "volume", "ls", "--format", "{{.Name}}").splitlines()
        if v.startswith(prefix)
    )


def networks(prefix):
    return sorted(
        v
        for v in run("docker", "network", "ls", "--format", "{{.Name}}").splitlines()
        if v.startswith(prefix)
    )


def machine(container):
    try:
        return run("docker", "exec", container, "cat", "/var/lib/peri-swarm/machine-id")
    except Exception as error:
        return "error:" + type(error).__name__


def dbs():
    return run(
        "docker",
        "exec",
        "wbnext-m1-swarm-postgres-1",
        "psql",
        "-U",
        "peri",
        "-d",
        "peri_session",
        "-Atc",
        "select datname from pg_database where datname like 'peri%' order by 1",
    ).splitlines()


def tables():
    return run(
        "docker",
        "exec",
        "wbnext-m1-swarm-postgres-1",
        "psql",
        "-U",
        "peri",
        "-d",
        "peri_swarm_state",
        "-Atc",
        "select tablename from pg_tables where schemaname='public' order by 1",
    ).splitlines()


data = {
    "old_stack": containers("peri-swarm"),
    "new_stack": containers("wbnext-m1-swarm"),
    "old_volumes": volumes("peri-swarm_"),
    "new_volumes": volumes("wbnext-m1-swarm_"),
    "old_networks": networks("peri-swarm_"),
    "new_networks": networks("wbnext-m1-swarm_"),
    "old_machine_id": machine("peri-swarm-peri-swarm-1"),
    "new_machine_id": machine("wbnext-m1-swarm-peri-swarm-1"),
    "new_databases": dbs(),
    "new_state_tables": tables(),
    "host_listeners": run("ss", "-ltnp"),
}
print(json.dumps(data, ensure_ascii=False, indent=2))
