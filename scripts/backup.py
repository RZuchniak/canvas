#!/usr/bin/env python3
"""Consistent, stopped-volume Canvas backups. Requires Python 3.10+ and Docker Compose v2."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[1]
HELPER_IMAGE = "alpine:3.22.2"
VOLUMES = ("database", "assets", "archives", "archive-credentials", "security-reports", "auth-db", "local-accounts", "proxy-data", "proxy-config")


def run(args, *, capture=False, check=True):
    return subprocess.run(args, cwd=ROOT, check=check, text=True,
                          stdout=subprocess.PIPE if capture else None).stdout


def compose(project, *args, capture=False):
    base = ["docker", "compose"]
    if project:
        base += ["--project-name", project]
    return run(base + ["--profile", "auth", "--profile", "local-auth", *args], capture=capture)


def configuration(project):
    return json.loads(compose(project, "config", "--format", "json", capture=True))


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def volume_exists(name):
    return subprocess.run(["docker", "volume", "inspect", name], stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL).returncode == 0


def copy_source(target, *, include_config=True):
    target.mkdir()
    for name in ("src", "spacetimedb", "crates", "contracts", "companion", "deploy", "scripts", "docs", "public", "licenses"):
        source = ROOT / name
        if source.exists():
            ignored = ("target", "node_modules", "__pycache__", "*.pyc")
            if name == "companion":
                ignored += ("data",)
            shutil.copytree(source, target / name, ignore=shutil.ignore_patterns(*ignored))
    for file in ROOT.iterdir():
        if file.name == ".env" and not include_config:
            continue
        if file.is_file() and (file.suffix in (".json", ".yaml", ".yml", ".toml", ".lock", ".html", ".ts", ".md") or file.name in ("Dockerfile", ".env", ".gitignore", ".dockerignore", ".gitattributes", "LICENSE", "NOTICE", "canvas", "VERSION", "IMAGES.list", "IMAGES.sha256", ".canvas-admin")):
            shutil.copy2(file, target / file.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path, help="New backup directory outside the source tree")
    parser.add_argument("--project-name")
    parser.add_argument("--leave-stopped", action="store_true", help="Keep the services stopped after a successful backup")
    args = parser.parse_args()
    destination = args.destination.resolve()
    if destination == ROOT or ROOT in destination.parents or destination.exists():
        parser.error("Destination must be a NEW directory outside the project tree")
    config = configuration(args.project_name)
    project = config["name"]
    # Pull before maintenance starts. Never rely on a network download while writes are stopped.
    if subprocess.run(["docker", "image", "inspect", HELPER_IMAGE], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
        run(["docker", "pull", HELPER_IMAGE])
    active = compose(project, "ps", "--services", "--status", "running", capture=True).split()
    if "publish" in active:
        raise RuntimeError("Wait for publishing to finish before starting a backup")
    active_ids = compose(project, "ps", "--quiet", "--status", "running", capture=True).split()
    database = compose(project, "ps", "--all", "--quiet", "database", capture=True).split()
    if len(database) != 1:
        raise RuntimeError("Expected exactly one database container in this project")
    destination.mkdir(parents=True, mode=0o700)
    manifest = {"format": 3, "complete": False, "createdAt": datetime.now(timezone.utc).isoformat(),
                "project": project, "spacetimeVersion": "2.12.0", "helperImage": HELPER_IMAGE,
                "servicesRunning": active, "volumes": {}, "checksums": {}, "images": {}}
    try:
        # Remove public ingress first, then drain web requests, then stop all data/auth services.
        compose(project, "stop", "--timeout", "30", "proxy", "web")
        compose(project, "stop", "--timeout", "30", "archive-worker")
        if "database" in active:
            # 2.12 Standalone handles Ctrl+C. Pass the signal explicitly so an
            # existing container still configured for SIGTERM drains too.
            run(["docker", "stop", "--signal", "SIGINT", "--timeout", "120", database[0]])
        compose(project, "stop", "--timeout", "120")
        exit_code = run(["docker", "inspect", "--format", "{{.State.ExitCode}}", database[0]], capture=True).strip()
        if exit_code != "0":
            raise RuntimeError(f"Database exited with status {exit_code}. Backup stopped before copying volumes.")
        if compose(project, "ps", "--services", "--status", "running", capture=True).strip():
            raise RuntimeError("Services remain running; refusing inconsistent backup")
        for key in VOLUMES:
            if key not in config["volumes"]:
                continue
            name = config["volumes"][key]["name"]
            if not volume_exists(name):
                if key in ("database", "assets", "archives", "archive-credentials", "security-reports") or (key == "local-accounts" and "organization-auth" in active):
                    raise RuntimeError(f"Required volume absent: {key}")
                continue
            if run(["docker", "ps", "--quiet", "--filter", f"volume={name}"], capture=True).strip():
                raise RuntimeError(f"A running container still mounts volume {name}; refusing live backup")
            filename = f"{key}.tar.gz"
            run(["docker", "run", "--rm", "--network", "none", "--mount", f"type=volume,src={name},dst=/source,readonly",
                 "--mount", f"type=bind,src={destination},dst=/backup", HELPER_IMAGE,
                 "tar", "-czpf", f"/backup/{filename}", "-C", "/source", "."])
            manifest["volumes"][key] = filename
        copy_source(destination / "source")
        for service, detail in config["services"].items():
            image = detail.get("image")
            if image:
                result = subprocess.run(["docker", "image", "inspect", image, "--format", "{{.Id}}"], capture_output=True, text=True)
                manifest["images"][service] = {"reference": image, "id": result.stdout.strip()}
        for path in destination.rglob("*"):
            if path.is_file():
                manifest["checksums"][path.relative_to(destination).as_posix()] = digest(path)
        manifest["complete"] = True
        (destination / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        print(f"Consistent backup completed: {destination}")
    finally:
        # Compose start can start dependencies too, including the completed
        # publisher. Resume the exact running containers without reapplying config.
        if active_ids and (not args.leave_stopped or not manifest["complete"]):
            run(["docker", "start", *active_ids])
        if not manifest["complete"]:
            print("Backup failed: directory is incomplete and must not be restored.", file=sys.stderr)


if __name__ == "__main__":
    main()
