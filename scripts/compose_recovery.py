#!/usr/bin/env python3
"""Rehearse cold recovery between two isolated Compose projects on one Docker host."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from uuid import uuid4

from backup import ROOT, copy_source


PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
)
LAB_ENV = {
    key: value for key, value in os.environ.items()
    if not key.startswith(("CANVAS_", "COMPOSE_"))
}


def run(folder, *args, capture=False, check=True):
    return subprocess.run(args, cwd=folder, env=LAB_ENV, check=check, text=True,
                          stdout=subprocess.PIPE if capture else None).stdout


def compose(folder, project, *args, **options):
    return run(folder, "docker", "compose", "--project-name", project, *args, **options)


def write_json(path, payload):
    pending = path.with_suffix(".tmp")
    pending.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    pending.replace(path)


def wait_for(check, description, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = check()
        if value:
            return value
        time.sleep(0.25)
    raise RuntimeError(f"Timed out waiting for {description}")


class Canvas:
    def __init__(self, port):
        self.origin = f"http://127.0.0.1:{port}"
        self.base = "/v1/database/canvas"

    def request(self, path, *, token=None, body=None, mime="application/json", expected=200):
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        if body is not None:
            headers["Content-Type"] = mime
        req = Request(self.origin + path, data=body, headers=headers)
        try:
            with urlopen(req, timeout=8) as response:
                status, content = response.status, response.read()
        except HTTPError as error:
            status, content = error.code, error.read()
        if status != expected:
            raise RuntimeError(f"{path}: expected {expected}, received {status}: {content[:350]!r}")
        return content

    def call(self, token, name, *args):
        self.request(f"{self.base}/call/{name}", token=token, body=json.dumps(args).encode())

    def query(self, token, sql):
        return json.loads(self.request(f"{self.base}/sql", token=token,
                                       body=sql.encode(), mime="text/plain"))[0]["rows"]

    def identity(self):
        return json.loads(self.request("/v1/identity", body=b""))

    def ready(self):
        try:
            return json.loads(self.request("/api/health"))["status"] == "ok"
        except (OSError, RuntimeError):
            return False

    def instance_id(self):
        return json.loads(self.request("/api/instance"))["id"]


def configure(source, port):
    values = {
        "CANVAS_DATABASE": "canvas",
        "CANVAS_BIND": "127.0.0.1",
        "CANVAS_HTTP_PORT": str(port),
        "CANVAS_HTTPS_PORT": str(port + 1),
        "CANVAS_SITE": ":80",
        "CANVAS_PUBLIC_URL": f"http://127.0.0.1:{port}",
        "CANVAS_INVITE_ONLY": "true",
        "CANVAS_AUTH_DB_PASSWORD": secrets.token_hex(32),
        "CANVAS_AUTH_ADMIN_PASSWORD": secrets.token_hex(32),
    }
    with (source / ".env").open("x", encoding="utf-8") as config:
        config.write("".join(f"{key}={value}\n" for key, value in values.items()))
    (source / ".env").chmod(0o600)


def drill(lab, port, observer):
    source = lab / "source"
    backup = lab / "backup"
    primary, recovery = lab.name + "-primary", lab.name + "-recovered"
    copy_source(source, include_config=False)
    configure(source, port)
    app = Canvas(port)
    acknowledged = []
    board, invite, thread, reply, snapshot = (str(uuid4()) for _ in range(5))
    started_recovery = False

    def write_scene(actor, element, text=None, file_id=None):
        operation = str(uuid4())
        content = {"id": element, "type": "image" if file_id else "text"}
        content.update({"fileId": file_id} if file_id else {"text": text})
        patch = {"id": element, "json": json.dumps(content), "expected_revision": 0, "deleted": False}
        app.call(actor, "apply_scene", board, operation, int(time.time() * 1000), [patch])
        acknowledged.append({"opId": operation, "element": element, "acknowledgedAt": time.time()})
        write_json(lab / "acknowledged.json", acknowledged)

    try:
        compose(source, primary, "up", "--no-build", "--pull", "never", "-d", "--wait", "--wait-timeout", "120")
        instance = app.instance_id()
        publisher = compose(source, primary, "exec", "-T", "database", "jq", "-er", ".token",
                            "/state/cli/owner.json", capture=True).strip()
        owner, editor, outsider = (app.identity() for _ in range(3))
        compose(source, primary, "exec", "-T", "database", "/app/admin-account.sh", owner["identity"], "admin")
        owner, editor, outsider = (actor["token"] for actor in (owner, editor, outsider))
        for actor, name in ((owner, "Recovery owner"), (editor, "Recovery guest"), (outsider, "Recovery outsider")):
            app.call(actor, "set_profile", name)
        app.call(publisher, "configure_retention", 100, 2, 500)
        app.call(owner, "create_board", board, "Compose recovery board")
        invite_token = secrets.token_hex(32)
        app.call(owner, "create_invite", board, invite, invite_token, "editor", 24)
        app.call(editor, "redeem_invite", invite_token)
        image = json.loads(app.request(f"/api/assets/{board}", token=owner, body=PNG, mime="image/png"))
        write_scene(owner, "fixture-image", file_id=image["id"])
        write_scene(editor, "before-backup", "Before the backup")
        app.call(editor, "add_comment", board, thread, "A private comment", 1, 2, "before-backup")
        app.call(owner, "reply_to_comment", thread, reply, "A private reply")
        app.call(owner, "resolve_comment", thread, True)
        app.call(owner, "save_snapshot", board, snapshot, "Cold recovery checkpoint")
        for label in ("Second checkpoint", "Third checkpoint"):
            app.call(owner, "save_snapshot", board, str(uuid4()), label)

        def durable_archive():
            rows = app.query(publisher, f"SELECT id,sha256,state FROM archive_record WHERE source_id='{snapshot}'")
            return rows[0] if rows and rows[0][2] == "durable" else None

        archive_id, archive_sha, _ = wait_for(durable_archive, "the disk archive acknowledgement", 45)
        report_id = str(uuid4())
        report = urlencode({"submission_id": report_id, "title": "Synthetic Compose recovery report",
                            "details": "This report is only a recovery fixture.", "contact": ""}).encode()
        app.request("/security/report", body=report, mime="application/x-www-form-urlencoded", expected=201)
        app.request(f"/api/operator/security-reports/{report_id}", token=owner, body=b'{"closed":true}')
        expected_scene = app.query(editor, f"SELECT element_id,json,revision FROM board_elements WHERE board_id='{board}'")
        expected_replies = app.query(editor, f"SELECT id,body FROM board_comment_replies WHERE board_id='{board}'")
        # Keep .env invite-only and make the current database policy different.
        # Accidentally running the publisher will overwrite this policy.
        app.call(publisher, "configure_admission", False)
        assert app.query(owner, "SELECT invite_only FROM my_admission") == [[False]]
        before_ops = [record["opId"] for record in acknowledged]
        print("Fixture ready. Taking the stopped-volume backup.", flush=True)
        backup_start = time.monotonic()
        run(source, sys.executable, "scripts/backup.py", str(backup), "--project-name", primary)
        wait_for(app.ready, "the primary restart", 40)
        backup_seconds = round(time.monotonic() - backup_start, 2)
        run(source, sys.executable, "scripts/restore.py", str(backup), "--verify-only")
        assert app.instance_id() == instance
        assert app.query(owner, "SELECT invite_only FROM my_admission") == [[False]]
        write_scene(editor, "after-backup", "This edit was acknowledged after the backup")
        late_op = acknowledged[-1]["opId"]
        assert app.query(editor, f"SELECT op_id FROM my_receipts WHERE op_id='{late_op}'") == [[late_op]]

        if observer:
            write_json(observer / "session.json", {"origin": app.origin, "board": board, "token": editor})
            print("Browser observer may connect now.", flush=True)
            wait_for(lambda: (observer / "ready").is_file(), "the browser subscription", 75)

        recovery_start = time.monotonic()
        compose(source, primary, "stop", "--timeout", "30", "proxy")
        compose(source, primary, "stop", "--timeout", "60")
        assert not compose(source, primary, "ps", "--services", "--status", "running", capture=True).strip()
        assert not app.ready(), "The old endpoint must be unavailable before the restore starts"
        restored_source = backup / "source"
        run(restored_source, sys.executable, "scripts/restore.py", str(backup), "--project-name", recovery)
        manifest = json.loads((backup / "manifest.json").read_text(encoding="utf-8"))
        for name in ("database", "web", "proxy"):
            image_record = manifest["images"][name]
            current_image = run(restored_source, "docker", "image", "inspect", image_record["reference"],
                                "--format", "{{.Id}}", capture=True).strip()
            assert current_image == image_record["id"], f"Wrong image for {name}"
        started_recovery = True
        restore_up = ("up", "--no-build", "--pull", "never", "--no-deps", "-d", "--wait", "--wait-timeout", "120")
        compose(restored_source, recovery, *restore_up, "database")
        compose(restored_source, recovery, *restore_up, "web", "archive-worker", "proxy")
        assert not compose(restored_source, recovery, "ps", "--all", "--quiet", "publish", capture=True).strip()

        assert app.instance_id() == instance
        assert app.query(owner, "SELECT admin FROM my_admission") == [[True]]
        assert app.query(owner, "SELECT invite_only FROM my_admission") == [[False]]
        assert app.query(editor, f"SELECT role FROM my_boards WHERE id='{board}'") == [["editor"]]
        assert app.query(outsider, f"SELECT id FROM my_boards WHERE id='{board}'") == []
        scene = app.query(editor, f"SELECT element_id,json,revision FROM board_elements WHERE board_id='{board}'")
        assert all(row in scene for row in expected_scene)
        assert all(row[0] != "after-backup" for row in scene)
        for op in before_ops:
            actor = owner if op == before_ops[0] else editor
            assert app.query(actor, f"SELECT op_id FROM my_receipts WHERE op_id='{op}'") == [[op]]
        assert app.query(editor, f"SELECT op_id FROM my_receipts WHERE op_id='{late_op}'") == []
        write_scene(editor, "after-restore", "An existing collaborator can edit after recovery")
        assert app.query(editor, f"SELECT element_id FROM board_elements WHERE board_id='{board}' AND element_id='after-restore'") == [["after-restore"]]
        recovery_seconds = round(time.monotonic() - recovery_start, 2)

        assert app.query(editor, f"SELECT resolved FROM board_comments WHERE id='{thread}'") == [[True]]
        assert app.query(editor, f"SELECT id,body FROM board_comment_replies WHERE board_id='{board}'") == expected_replies
        assert app.request(image["url"], token=editor) == PNG
        app.request(image["url"], token=outsider, expected=403)
        archive = app.request(f"/api/archives/{board}/{archive_id}", token=editor)
        assert hashlib.sha256(archive).hexdigest() == archive_sha
        app.request(f"/api/archives/{board}/{archive_id}", token=outsider, expected=403)
        reports = json.loads(app.request("/api/operator/security-reports", token=owner))
        assert len(reports) == 1 and reports[0]["id"] == report_id and reports[0]["closed"] is True
        app.request("/api/operator/security-reports", token=outsider, expected=403)

        browser_result = None
        if observer:
            wait_for(lambda: (observer / "result.json").is_file(), "the browser edit after recovery", 60)
            browser_result = json.loads((observer / "result.json").read_text(encoding="utf-8"))
            assert browser_result["result"] == "PASS"
        app.call(owner, "revoke_invite", invite)
        assert app.query(editor, f"SELECT id FROM my_boards WHERE id='{board}'") == []
        app.request(image["url"], token=editor, expected=403)
        result = {
            "result": "PASS", "backupAndResumeSeconds": backup_seconds,
            "cutoverToVerifiedEditSeconds": recovery_seconds,
            "preBackupEditsRecovered": len(before_ops), "postBackupAcknowledgedEditsMissing": 1,
            "volumes": sorted(manifest["volumes"]), "browser": browser_result,
            "operatorPolicyPreserved": True,
            "scope": "Single Docker host, guest identities, same loopback address and separate Compose volumes. Synthetic data and a planned cutover from a stopped backup.",
        }
        write_json(lab / "result.json", result)
        print(json.dumps(result, indent=2), flush=True)
        print(f"Recovery evidence: {lab / 'result.json'}", flush=True)
    finally:
        if started_recovery:
            compose(backup / "source", recovery, "stop", "--timeout", "30", check=False)
        compose(source, primary, "stop", "--timeout", "30", check=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="New private directory outside the source tree")
    parser.add_argument("--port", type=int, default=3190, help="Loopback HTTP port (the next port is reserved for HTTPS)")
    parser.add_argument("--observer", type=Path, help="Optional new private directory for a local browser observer")
    args = parser.parse_args()
    directory = args.directory.resolve()
    if directory == ROOT or ROOT in directory.parents or directory.exists():
        parser.error("Use a new directory outside the source tree")
    if not 1024 <= args.port < 65535:
        parser.error("Use an unprivileged port with room for the HTTPS port")
    for port in (args.port, args.port + 1):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", port))
    observer = args.observer.resolve() if args.observer else None
    if observer:
        observer.mkdir(mode=0o700)
    # Never derive the Compose project from a user-supplied directory name.
    directory.mkdir(mode=0o700)
    lab = directory / ("canvas-recovery-" + uuid4().hex[:10])
    lab.mkdir(mode=0o700)
    drill(lab, args.port, observer)


if __name__ == "__main__":
    main()
