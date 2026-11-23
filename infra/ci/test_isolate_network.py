#!/usr/bin/env python3
"""Offline safeguards for explicit isolated Docker-network reservation."""
from __future__ import annotations

from ipaddress import ip_network
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
import isolate_network as net


class IsolatedNetworkTests(unittest.TestCase):
    def test_candidate_avoids_existing_docker_and_host_routes(self):
        blocked = [ip_network("10.252.64.0/28"),
                   ip_network("10.252.64.16/28"),
                   ip_network("172.30.0.0/16")]
        candidates = net.free_candidate(blocked)
        self.assertGreater(len(candidates), 0)
        self.assertEqual(str(candidates[0]), "10.252.64.32/28")
        for candidate in candidates:
            self.assertFalse(any(candidate.overlaps(existing) for existing in blocked))

    def test_candidate_rejects_exhausted_private_block(self):
        self.assertEqual(net.free_candidate([net.BLOCK]), [])

    def test_refuses_preexisting_project_network(self):
        with tempfile.TemporaryDirectory() as root:
            with patch.object(net, "network_details", return_value={"Id": "other"}):
                with self.assertRaisesRegex(RuntimeError, "Refusing to reuse"):
                    net.reserve("canary", {}, Path(root))

    def test_release_refuses_foreign_network(self):
        reservation = {"name": "ci_example_default", "project": "ci_example",
                       "subnet": "10.252.64.0/28"}
        with patch.object(net, "network_details",
                          return_value={"Labels": {net.LABEL_PROJECT: "another",
                                                   net.LABEL_NETWORK: "default"},
                                        "IPAM": {"Config": [{"Subnet": "10.252.64.0/28"}]},
                                        "Containers": {}}):
            with patch.object(net, "execute") as execute:
                with self.assertRaisesRegex(RuntimeError, "ownership changed"):
                    net.release(reservation)
                execute.assert_not_called()

    def test_release_refuses_attached_containers(self):
        reservation = {"name": "ci_example_default", "project": "ci_example",
                       "subnet": "10.252.64.0/28"}
        with patch.object(net, "network_details",
                          return_value={"Labels": {net.LABEL_PROJECT: "ci_example",
                                                   net.LABEL_NETWORK: "default"},
                                        "IPAM": {"Config": [{"Subnet": "10.252.64.0/28"}]},
                                        "Containers": {"unknown": {}}}):
            with patch.object(net, "execute") as execute:
                with self.assertRaisesRegex(RuntimeError, "attached containers"):
                    net.release(reservation)
                execute.assert_not_called()

    def test_release_only_owned_orphan(self):
        reservation = {"name": "ci_example_default", "project": "ci_example",
                       "subnet": "10.252.64.0/28"}
        with patch.object(net, "network_details",
                          return_value={"Labels": {net.LABEL_PROJECT: "ci_example",
                                                   net.LABEL_NETWORK: "default"},
                                        "IPAM": {"Config": [{"Subnet": "10.252.64.0/28"}]},
                                        "Containers": {}}):
            with patch.object(net, "execute") as execute:
                self.assertEqual(net.release(reservation), "orphan-removed-safely")
                execute.assert_called_once_with("docker", "network", "rm", "ci_example_default")


if __name__ == "__main__":
    unittest.main(verbosity=2)
