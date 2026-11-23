#!/usr/bin/env python3
"""GitHub Actions quota-free, fail-closed 2X1 CI runner.

Runs the exact scripted CI gates on an authorized isolated test host and stores
evidence outside GitHub Actions storage. Never merges, deploys or sends WhatsApp.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

try:
    import yaml
except ImportError as exc:
    raise SystemExit("PyYAML is required on the test host (python3-yaml)") from exc

from isolate_network import reserve as reserve_test_network, release as release_test_network

REPO = "DevOps-Solutions-IA/2X1-Burger-Co"
BRANCH = "integration/preprod-unified-20261122"
PR_URL = "https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/64"
STAGES = {"preflight", "quality-import", "artifact", "e2e", "recovery", "canary", "report"}
JOB_NAMES = {"artifact": "artifact", "e2e": "ephemeral-e2e",
             "recovery": "recovery-drill", "canary": "canary-rollback"}
CONTEXTS = {"preflight": "server-ci/preflight",
            "quality-import": "server-ci/quality-verified",
            "artifact": "server-ci/artifact",
            "e2e": "server-ci/ephemeral-e2e",
            "recovery": "server-ci/recovery-drill",
            "canary": "server-ci/canary-rollback"}


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def call(*command: str, cwd: Path | None = None, check: bool = True) -> str:
    p = subprocess.run(command, cwd=cwd, capture_output=True, text=True, errors="replace", check=False)
    if check and p.returncode:
        raise RuntimeError(f"{command[0]} failed ({p.returncode}): {p.stderr[-600:]}")
    return p.stdout.strip()


def git(repo: Path, *args: str) -> str:
    return call("git", *args, cwd=repo)


def sha_file(path: Path) -> str:
    h = sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def json_write(path: Path, data: dict) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as file:
        json.dump(data, file, indent=2, sort_keys=True, ensure_ascii=False)
        file.write("\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def gh_json(endpoint: str) -> dict:
    return json.loads(call("gh", "api", endpoint))


def status(sha: str, phase: str, state: str, details: str) -> None:
    if phase not in CONTEXTS:
        return
    description = details.replace("\n", " ")[:135]
    command = ["gh", "api", "-X", "POST", f"repos/{REPO}/statuses/{sha}",
               "-f", f"state={state}", "-f", f"context={CONTEXTS[phase]}",
               "-f", f"description={description}", "-f", f"target_url={PR_URL}"]
    call(*command)


def verify_checkout(repo: Path, expected_sha: str | None) -> str:
    root = Path(git(repo, "rev-parse", "--show-toplevel")).resolve()
    if root != repo.resolve():
        raise RuntimeError("Expected exact checkout root; unsafe or nested path")
    branch = git(repo, "branch", "--show-current")
    if branch != BRANCH:
        raise RuntimeError(f"Refusing to run on {branch!r}; expected {BRANCH!r}")
    remote = git(repo, "remote", "get-url", "origin")
    if remote not in (
        "git@github.com:DevOps-Solutions-IA/2X1-Burger-Co.git",
        "https://github.com/DevOps-Solutions-IA/2X1-Burger-Co.git",
    ):
        raise RuntimeError("Remote repository does not match allowlist")
    head = git(repo, "rev-parse", "HEAD")
    if expected_sha and head != expected_sha:
        raise RuntimeError("HEAD differs from requested immutable candidate SHA")
    if git(repo, "status", "--porcelain"):
        raise RuntimeError("Dirty checkout: no dirty release or runtime candidate allowed")
    return head


def evidence_paths(root: Path, sha: str) -> tuple[Path, Path]:
    if not re.fullmatch(r"[a-f0-9]{40}", sha):
        raise RuntimeError("Invalid candidate commit")
    root = root.expanduser().resolve()
    if root == Path("/") or root == Path("/tmp"):
        raise RuntimeError("Evidence root is too broad")
    old_umask = os.umask(0o077)
    try:
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        d = root / sha
        d.mkdir(exist_ok=True, mode=0o700)
        runtime = d / "runtime"
        runtime.mkdir(exist_ok=True, mode=0o700)
        if d.is_symlink() or runtime.is_symlink():
            raise RuntimeError("Symlink in evidence location")
        return d, runtime
    finally:
        os.umask(old_umask)


def verify_dep(receipts: Path, name: str, sha: str) -> dict:
    path = receipts / f"{name}.json"
    if not path.is_file():
        raise RuntimeError(f"Dependency {name} has not passed")
    evidence = json.loads(path.read_text())
    if evidence.get("sha") != sha or evidence.get("result") != "success":
        raise RuntimeError(f"Dependency {name} is not successful for exact SHA")
    return evidence


def write_receipt(directory: Path, phase: str, sha: str, result: str,
                  source: str, steps: list[dict], error: str | None = None,
                  extra: dict | None = None) -> Path:
    payload = {
        "schema": "2x1-server-ci-evidence-v1", "phase": phase, "sha": sha,
        "source": source, "result": result, "timestamp": utcnow(),
        "steps": steps, "error": error, "extra": extra or {},
    }
    path = directory / f"{phase}.json"
    json_write(path, payload)
    return path


def run_command(directory: Path, repo: Path, phase: str, name: str, cmd: str,
                env: dict[str, str], index: int) -> dict:
    logpath = directory / f"{phase}-{index:02d}.log"
    started = utcnow()
    print(f"[{started}] {phase}: {name}", flush=True)
    with logpath.open("wb") as log:
        proc = subprocess.run(["bash", "-euo", "pipefail", "-c", cmd],
                              cwd=repo, env=env, stdout=log, stderr=subprocess.STDOUT)
    record = {"name": name, "exit": proc.returncode,
              "started": started, "finished": utcnow(),
              "log": logpath.name, "log_sha256": sha_file(logpath)}
    print(f"  {'PASS' if proc.returncode == 0 else 'FAIL'}: {name} (exit {proc.returncode})", flush=True)
    if proc.returncode:
        tail = logpath.read_text(encoding="utf-8", errors="replace").splitlines()[-16:]
        # Show limited local diagnostics; never put raw logs in GitHub status/comment.
        print("\n".join(tail)[-2400:], file=sys.stderr, flush=True)
        raise StageFailure(f"Scripted step failed: {name}", record)
    return record


class StageFailure(Exception):
    def __init__(self, message: str, record: dict | None = None):
        super().__init__(message)
        self.record = record


def replace_expr(value: str, sha: str, runtime: Path) -> str:
    value = value.replace("${{ github.sha }}", sha)
    value = value.replace("${{ runner.temp }}", str(runtime))
    if "${{" in value:
        raise RuntimeError("Unknown GitHub expression in CI, fail closed")
    return value


def verify_local_path(repo: Path, raw: str, sha: str, runtime: Path,
                      required: bool) -> list[Path]:
    paths = []
    for part in raw.splitlines():
        value = replace_expr(part.strip(), sha, runtime)
        if not value:
            continue
        path = Path(value)
        if not path.is_absolute():
            path = repo / path
        if path.is_file():
            paths.append(path)
        elif path.is_dir():
            paths.extend(x for x in path.rglob("*") if x.is_file())
        elif required:
            raise StageFailure(f"Required evidence path absent: {value}")
    if required and not paths:
        raise StageFailure("No files found in mandatory evidence output")
    return paths


def import_quality(repo: Path, directory: Path, sha: str, run_id: int) -> list[dict]:
    if run_id < 1:
        raise RuntimeError("GitHub run id is required to import quality")
    run = gh_json(f"repos/{REPO}/actions/runs/{run_id}")
    if run.get("head_sha") != sha or run.get("name") != "CI" or run.get("status") != "completed":
        raise RuntimeError("Imported run name/SHA/state does not match candidate")
    jobs = gh_json(f"repos/{REPO}/actions/runs/{run_id}/jobs?per_page=100")["jobs"]
    jobs = [j for j in jobs if j["name"] == "quality"]
    if len(jobs) != 1:
        raise RuntimeError("Unable to identify exact quality job")
    job = jobs[0]
    steps = job["steps"]
    upload_idx = next((i for i, x in enumerate(steps) if x["name"].startswith("Run actions/upload-artifact@")), -1)
    if upload_idx < 0:
        raise RuntimeError("No known storage quota failure step")
    if steps[upload_idx]["conclusion"] != "failure":
        raise RuntimeError("Quality failure is not the artifact upload step")
    if not all(x["conclusion"] == "success" for x in steps[:upload_idx]):
        raise RuntimeError("A substantive quality gate did not pass, refusing import")
    if steps[upload_idx - 1]["name"] != "Generate CycloneDX SBOM":
        raise RuntimeError("Unrecognized CI step order; cannot import quality")
    if any(x["conclusion"] == "failure" for x in steps[upload_idx + 1:]):
        raise RuntimeError("Additional quality failures found")
    # The exact failure was independently inspected in the job log; check text on import.
    logs = directory / "github-quality-job.log"
    with logs.open("wb") as fp:
        p = subprocess.run(["gh", "api", f"repos/{REPO}/actions/jobs/{job['id']}/logs"],
                           stdout=fp, stderr=subprocess.PIPE)
    if p.returncode:
        raise RuntimeError("Could not retrieve the immutable quality job log")
    logtext = logs.read_text(encoding="utf-8", errors="replace")
    if "Artifact storage quota has been hit" not in logtext:
        raise RuntimeError("GitHub failure is not verified as artifact storage quota")
    if "With the provided path, there will be 1 file uploaded" not in logtext:
        raise RuntimeError("SBOM upload step did not find its evidence file")
    return [{"name": x["name"], "exit": 0, "source_run": run_id, "job_id": job["id"],
             "github_conclusion": x["conclusion"], "job_log_sha256": sha_file(logs)}
            for x in steps[:upload_idx]]


def local_preflight(directory: Path, repo: Path, sha: str) -> list[dict]:
    env = dict(os.environ, CI="true")
    steps = [
        ("Owner parity exact code approval", "node --test infra/testing/owner-parity.test.mjs"),
        ("Release and rollback safety", "node --test infra/release/release-safety.test.mjs infra/release/restore-validation.test.mjs infra/release/rollback-drill.test.mjs infra/release/migration-attestation.test.mjs"),
        ("No committed secrets", "./infra/release/secret-scan.sh"),
    ]
    return [run_command(directory, repo, "preflight", name, cmd, env, i)
            for i, (name, cmd) in enumerate(steps, 1)]


def workflow_stage(directory: Path, repo: Path, runtime: Path, sha: str, phase: str) -> list[dict]:
    conf = yaml.safe_load((repo / ".github/workflows/ci.yml").read_text(encoding="utf-8"))
    job = conf["jobs"][JOB_NAMES[phase]]
    env = dict(os.environ)
    env.update({"CI": "true", "GITHUB_SHA": sha, "GITHUB_WORKSPACE": str(repo),
                "RUNNER_TEMP": str(runtime),
                "EPHEMERAL_RUN_ROOT": str(runtime / "ephemeral-runs"),
                "RECOVERY_RUN_ROOT": str(runtime / "recovery-runs"),
                "EPHEMERAL_EVIDENCE_ROOT": str(directory / "e2e-evidence"),
                "RECOVERY_EVIDENCE_ROOT": str(directory / "recovery-evidence")})
    if int(call("node", "-p", "process.versions.node.split('.')[0]")) != 22:
        raise RuntimeError("Expected Node.js 22 to match CI")
    if call("pnpm", "--version") != "10.16.0":
        raise RuntimeError("Expected pnpm 10.16.0 to match CI")
    records = []
    for i, step in enumerate(job["steps"], 1):
        name = step.get("name") or step.get("uses", "unnamed")
        action = step.get("uses")
        if action:
            known = ("actions/checkout@", "pnpm/action-setup@", "actions/setup-node@",
                     "actions/upload-artifact@", "actions/download-artifact@")
            if not action.startswith(known):
                raise StageFailure(f"Unknown GitHub action {action}, fail closed")
            if action.startswith("actions/download-artifact@"):
                verify_dep(directory, "artifact", sha)
                metadata = list((runtime / "release-artifacts").rglob("artifact-record.json"))
                if len(metadata) != 1:
                    raise StageFailure("Local release-metadata artifact absent or ambiguous")
                # Enforce exact archive integrity before reusing retained artifacts.
                record = json.loads(metadata[0].read_text())
                if record["manifest"]["gitCommit"] != sha:
                    raise StageFailure("Artifact record belongs to a different SHA")
                for x in ("api", "web"):
                    archive = metadata[0].parent / record[x]["archive"]
                    if "sha256:" + sha_file(archive) != record[x]["archiveDigest"]:
                        raise StageFailure(f"Local {x} archive SHA-256 mismatch")
                records.append({"name": name, "exit": 0, "source": "verified-local-artifact"})
            elif action.startswith("actions/upload-artifact@"):
                opts = step.get("with", {})
                declared = opts.get("path", "")
                evidence_redirects = {
                    ("e2e", ".engineering/evidence/phase-2-3/runs"):
                        str(directory / "e2e-evidence"),
                    ("recovery", ".engineering/evidence/phase-2-4/runs"):
                        str(directory / "recovery-evidence"),
                }
                local_path = evidence_redirects.get((phase, declared), declared)
                files = verify_local_path(repo, local_path, sha, runtime,
                                          opts.get("if-no-files-found", "warn") == "error")
                records.append({"name": name, "exit": 0, "source": "local-retained-evidence",
                                "count": len(files),
                                "sha256": {str(x.relative_to(directory)) if x.is_relative_to(directory) else x.name:
                                           sha_file(x) for x in files}})
            else:
                records.append({"name": name, "exit": 0, "source": "verified-existing-checkout-or-toolchain"})
            continue
        cmd = replace_expr(step["run"], sha, runtime)
        job_env = dict(env)
        for key, value in step.get("env", {}).items():
            job_env[key] = replace_expr(str(value), sha, runtime)
        reserved_steps = {
            "e2e": "Ephemeral contracts, RBAC, business and UI E2E",
            "recovery": "Encrypted backup, isolated restore and reconciliation",
            "canary": "Exact candidate canary, rollback and candidate restoration",
        }
        if name == reserved_steps.get(phase):
            reservation = reserve_test_network(phase, job_env, directory)
            network_path = directory / f"{phase}-network.json"
            json_write(network_path, {**reservation, "state": "reserved", "timestamp": utcnow()})
            try:
                record = run_command(directory, repo, phase, name, cmd, job_env, i)
            finally:
                cleanup = release_test_network(reservation)
                json_write(network_path, {**reservation, "state": "clean",
                                          "cleanup": cleanup, "timestamp": utcnow()})
            records.append(record)
        else:
            records.append(run_command(directory, repo, phase, name, cmd, job_env, i))
    return records


def publish_report(directory: Path, sha: str, push: bool) -> str:
    phases = ["preflight", "quality-import", "artifact", "e2e", "recovery", "canary"]
    rows = []
    for p in phases:
        fp = directory / f"{p}.json"
        if fp.exists():
            doc = json.loads(fp.read_text())
            rows.append(f"| {p} | {doc['result']} | {len(doc['steps'])} | `{sha_file(fp)}` |")
        else:
            rows.append(f"| {p} | pending / not executed | — | — |")
    complete = all((directory / f"{p}.json").exists() and
                   json.loads((directory / f"{p}.json").read_text()).get("result") == "success"
                   for p in ["quality-import", "artifact", "e2e", "recovery", "canary"])
    text = ("<!-- quota-free-2x1-ci-receipt -->\n"
            "### Validación aislada de servidor — sin almacenamiento de GitHub Actions\n\n"
            f"**Commit exacto:** `{sha}`  \n"
            f"**Resultado global:** {'PASSED' if complete else 'INCOMPLETE / NO-GO'}  \n"
            "La verificación utiliza un entorno aislado de pruebas. No se ha hecho merge, "
            "despliegue a producción ni envío externo de WhatsApp.\n\n"
            "| Etapa | Estado | Pasos | SHA-256 del recibo conservado en el servidor |\n"
            "|---|---|---:|---|\n" + "\n".join(rows) + "\n\n"
            "Los registros completos permanecen en el servidor autorizado con permisos privados. "
            "Los estados `server-ci/*` son independientes de los checks de GitHub Actions; "
            "**no sustituyen automáticamente las reglas de protección de ramas**.\n")
    if push:
        comment = directory / "pr-comment.md"
        comment.write_text(text)
        os.chmod(comment, 0o600)
        # Update only this tool's own prior comment to avoid PR spam.
        existing = gh_json(f"repos/{REPO}/issues/64/comments?per_page=100")
        matches = [item for item in existing if "<!-- quota-free-2x1-ci-receipt -->" in item.get("body", "")
                   and item.get("user", {}).get("login", "").lower() == "devopssolutionsia"]
        endpoint = f"repos/{REPO}/issues/comments/{matches[-1]['id']}" if matches else f"repos/{REPO}/issues/64/comments"
        args = ["gh", "api", "-X", "PATCH" if matches else "POST", endpoint, "-F", f"body=@{comment}"]
        call(*args)
    return text


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--repo-path", type=Path, required=True, help="Exact candidate checkout, must be clean")
    ap.add_argument("--phase", choices=sorted(STAGES), required=True)
    ap.add_argument("--expected-sha", help="Expected 40-character commit SHA")
    ap.add_argument("--github-run-id", type=int, help="Completed CI run used for quality import")
    ap.add_argument("--evidence-root", type=Path,
                    default=Path.home() / ".local/share/2x1-ci-evidence")
    ap.add_argument("--no-publish", action="store_true", help="Don't write GitHub commit status or PR comment")
    args = ap.parse_args()

    repo = args.repo_path.expanduser().resolve()
    sha = verify_checkout(repo, args.expected_sha)
    directory, runtime = evidence_paths(args.evidence_root, sha)
    lock = directory / "run.lock"
    with lock.open("w") as lock_fp:
        fcntl.flock(lock_fp, fcntl.LOCK_EX | fcntl.LOCK_NB)
        print(f"PROJECT {REPO}; CANDIDATE {sha}; PHASE {args.phase}; EVIDENCE {directory}", flush=True)
        if args.phase == "report":
            print(publish_report(directory, sha, not args.no_publish))
            return 0
        if args.phase == "artifact":
            verify_dep(directory, "quality-import", sha)
        if args.phase in ("e2e", "recovery", "canary"):
            verify_dep(directory, "artifact", sha)

        if not args.no_publish:
            status(sha, args.phase, "pending", "Isolated server validation started")
        records: list[dict] = []
        try:
            if args.phase == "quality-import":
                records = import_quality(repo, directory, sha, args.github_run_id or 0)
            elif args.phase == "preflight":
                records = local_preflight(directory, repo, sha)
            else:
                records = workflow_stage(directory, repo, runtime, sha, args.phase)
            verify_checkout(repo, sha)
            result = "success"
            error = None
        except Exception as exc:
            if isinstance(exc, StageFailure) and exc.record:
                records.append(exc.record)
            result, error = "failure", str(exc)
            print(f"FAIL-CLOSED {args.phase}: {error}", file=sys.stderr, flush=True)
        receipt = write_receipt(directory, args.phase, sha, result, str(Path(__file__).resolve()),
                                records, error=error,
                                extra={"workflow_sha256": sha_file(repo / ".github/workflows/ci.yml"),
                                       "runner_sha256": sha_file(Path(__file__))})
        print(f"RECEIPT: {receipt}; SHA256: {sha_file(receipt)}; STATUS: {result}", flush=True)
        if not args.no_publish:
            try:
                status(sha, args.phase, "success" if result == "success" else "failure",
                       f"{args.phase}: {len(records)} steps; {result}")
                print("GitHub commit status published.", flush=True)
            except Exception as exc:
                print(f"GitHub status publication error: {exc}", file=sys.stderr, flush=True)
                return 2
        return 0 if result == "success" else 1


if __name__ == "__main__":
    sys.exit(main())
