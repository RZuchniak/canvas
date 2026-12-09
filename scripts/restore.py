#!/usr/bin/env python3
"""Restore a stopped Canvas backup into EMPTY volumes only. Existing data is never overwritten."""
import argparse
import json
from pathlib import Path, PurePosixPath
import subprocess
import tarfile
from backup import ROOT, HELPER_IMAGE, VOLUMES, compose, configuration, digest, run, volume_exists


def safe_relative(value):
    path = PurePosixPath(value)
    return not path.is_absolute() and ".." not in path.parts and "\\" not in value


def validate_backup(directory):
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("format") not in (1, 2, 3) or manifest.get("complete") is not True:
        raise ValueError("Unsupported or incomplete backup")
    if not {"database", "assets"}.issubset(manifest.get("volumes", {})):
        raise ValueError("Missing required volumes")
    if manifest.get("format") in (2, 3) and not {"archives", "archive-credentials"}.issubset(manifest.get("volumes", {})):
        raise ValueError("Missing archive storage or worker credentials")
    if manifest.get("format") == 3 and "security-reports" not in manifest.get("volumes", {}):
        raise ValueError("Missing private security reports")
    for relative, expected in manifest["checksums"].items():
        if not safe_relative(relative):
            raise ValueError("Unsafe checksum path")
        path = directory / relative
        if path.is_symlink() or not path.is_file() or directory not in path.resolve().parents or digest(path) != expected:
            raise ValueError(f"Backup checksum failed: {relative}")
    for key, filename in manifest["volumes"].items():
        if key not in VOLUMES or filename != f"{key}.tar.gz" or filename not in manifest["checksums"]:
            raise ValueError("Unsafe volume archive")
        with tarfile.open(directory / filename, "r:gz") as archive:
            for member in archive:
                # Volume payloads must be ordinary files/directories. No device, link or path escapes.
                if not safe_relative(member.name) or not (member.isdir() or member.isfile()):
                    raise ValueError(f"Unsafe archive member: {member.name}")
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("backup", type=Path)
    parser.add_argument("--project-name", help="A new Compose project name is recommended for recovery drills")
    parser.add_argument("--verify-only", action="store_true", help="Check checksums and archives without contacting Docker")
    args = parser.parse_args()
    directory = args.backup.resolve()
    manifest = validate_backup(directory)
    if args.verify_only:
        print("Backup checksums and archive paths verified")
        return
    config = configuration(args.project_name)
    project = config["name"]
    if compose(project, "ps", "--services", "--status", "running", capture=True).strip():
        parser.error("Stop ALL target services before restoring; no live restore is permitted")
    if subprocess.run(["docker", "image", "inspect", HELPER_IMAGE], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
        run(["docker", "pull", HELPER_IMAGE])
    targets = {}
    for key in manifest["volumes"]:
        name = config["volumes"][key]["name"]
        targets[key] = name
        if run(["docker", "ps", "--quiet", "--filter", f"volume={name}"], capture=True).strip():
            parser.error(f"A running container mounts target volume {name}; stop it before restoring")
        if volume_exists(name):
            present = run(["docker", "run", "--rm", "--network", "none", "--mount", f"type=volume,src={name},dst=/target,readonly",
                           HELPER_IMAGE, "sh", "-c", "find /target -mindepth 1 -maxdepth 1 -print -quit"], capture=True)
            if present.strip():
                parser.error(f"Refusing nonempty target volume {name}; choose a NEW --project-name")
    # Validate every target before the first write. Name targets come from current Compose config only.
    for key, name in targets.items():
        if not volume_exists(name):
            run(["docker", "volume", "create", "--label", f"com.docker.compose.project={project}",
                 "--label", f"com.docker.compose.volume={key}", name])
        run(["docker", "run", "--rm", "--network", "none", "--mount", f"type=volume,src={name},dst=/target",
             "--mount", f"type=bind,src={directory},dst=/backup,readonly", HELPER_IMAGE,
             "tar", "-xzpf", f"/backup/{manifest['volumes'][key]}", "-C", "/target"])
    print(f"Restored project {project}. Services remain stopped. Use the backup's source/.env and matching images. Follow the recovery startup instructions to start services without rerunning the publisher.")


if __name__ == "__main__":
    main()
