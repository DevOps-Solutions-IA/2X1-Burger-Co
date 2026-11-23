#!/usr/bin/env python3
"""Offline/fail-closed tests for the quota-free server CI adapter."""
from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).parent))
import quota_free_ci as ci


class QuotaFreeCIContractTest(unittest.TestCase):
    def test_unknown_expression_is_rejected(self):
        with tempfile.TemporaryDirectory() as root:
            p = Path(root)
            self.assertEqual(ci.replace_expr("${{ github.sha }}", "a"*40, p), "a"*40)
            self.assertEqual(ci.replace_expr("${{ runner.temp }}/test", "a"*40, p), str(p / "test"))
            with self.assertRaisesRegex(RuntimeError, "Unknown GitHub expression"):
                ci.replace_expr("${{ secrets.PRODUCTION_PASSWORD }}", "a"*40, p)

    def test_missing_required_evidence_fails_closed(self):
        with tempfile.TemporaryDirectory() as root:
            p = Path(root)
            with self.assertRaises(ci.StageFailure):
                ci.verify_local_path(p, "unavailable-evidence/", "b"*40, p / "runtime", True)
            self.assertEqual(ci.verify_local_path(p, "unavailable-evidence/", "b"*40, p / "runtime", False), [])

    def test_receipt_is_private_and_bound_to_sha(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root)
            p = ci.write_receipt(directory, "preflight", "c"*40, "success", "test",
                                 [{"name": "real test", "exit": 0}])
            self.assertEqual(p.stat().st_mode & 0o777, 0o600)
            self.assertEqual(ci.verify_dep(directory, "preflight", "c"*40)["result"], "success")
            with self.assertRaisesRegex(RuntimeError, "different SHA|not successful"):
                ci.verify_dep(directory, "preflight", "d"*40)
            original = json.loads(p.read_text())
            original["result"] = "failure"
            ci.json_write(p, original)
            with self.assertRaisesRegex(RuntimeError, "not successful"):
                ci.verify_dep(directory, "preflight", "c"*40)

    def test_evidence_root_and_path_security(self):
        with tempfile.TemporaryDirectory() as root:
            d, runtime = ci.evidence_paths(Path(root) / "evidence", "e"*40)
            self.assertEqual(d.stat().st_mode & 0o777, 0o700)
            self.assertEqual(runtime.stat().st_mode & 0o777, 0o700)
            with self.assertRaises(RuntimeError):
                ci.evidence_paths(Path(root), "invalidsha")
            with self.assertRaises(RuntimeError):
                ci.evidence_paths(Path("/tmp"), "e"*40)

    def test_workflow_has_every_real_release_gate(self):
        repo = Path(__file__).resolve().parents[2]
        yaml = ci.yaml.safe_load((repo / ".github/workflows/ci.yml").read_text())
        self.assertIn("quality", yaml["jobs"])
        for phase, job in ci.JOB_NAMES.items():
            steps = yaml["jobs"][job]["steps"]
            self.assertTrue(any("run" in x for x in steps), phase)
            self.assertTrue(any("actions/upload-artifact@" in x.get("uses", "") for x in steps), phase)
            if phase in ("e2e", "recovery", "canary"):
                self.assertTrue(any("actions/download-artifact@" in x.get("uses", "") for x in steps), phase)
        self.assertIn("Generate CycloneDX SBOM",
                      [s.get("name") for s in yaml["jobs"]["quality"]["steps"]])

    def test_source_identity_requires_real_checkout(self):
        with tempfile.TemporaryDirectory() as root:
            with self.assertRaisesRegex(RuntimeError, "git failed"):
                ci.verify_checkout(Path(root), "f"*40)

    def test_no_unsafe_release_stage_without_exact_previous_phase(self):
        with tempfile.TemporaryDirectory() as root:
            d = Path(root)
            for expected in ("artifact", "quality-import"):
                with self.assertRaisesRegex(RuntimeError, "has not passed"):
                    ci.verify_dep(d, expected, "0"*40)

    def test_commit_contexts_cannot_impersonate_github_actions(self):
        self.assertTrue(all(x.startswith("server-ci/") for x in ci.CONTEXTS.values()))
        self.assertFalse(any(x == "CI/quality" for x in ci.CONTEXTS.values()))
        self.assertEqual(set(ci.JOB_NAMES), {"artifact", "e2e", "recovery", "canary"})


if __name__ == "__main__":
    unittest.main(verbosity=2)
