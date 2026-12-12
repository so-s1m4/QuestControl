import unittest
import tempfile
from pathlib import Path
from bridge import command


class Transport(unittest.TestCase):
    def plan(self, hosts):
        with tempfile.TemporaryDirectory() as temp:
            (Path(temp)/"stations").write_text(hosts)
            (Path(temp)/"destination").write_text("quest-vr@example.invalid")
            return command(temp)

    def test_dashboard_only(self):
        self.assertNotIn("127.0.0.1:1080",self.plan(""))

    def test_restricted(self):
        args=self.plan("192.168.31.56")
        self.assertIn("127.0.0.1:1080",args)
        self.assertIn("PermitRemoteOpen=192.168.31.56:1717 192.168.31.56:6101 192.168.31.56:22031 192.168.31.56:22035",args)
        for value in ("*", "192.168.31.131", "192.168.31.1","192.168.31.999","example.org","127.0.0.1","192.168.31.56 192.168.31.56"):
            with self.assertRaises(ValueError):
                self.plan(value)
