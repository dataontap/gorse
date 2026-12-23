"""Validation tests for the Dot eSIM Antigravity plugin bundle and /mcp/esim contract."""

from __future__ import annotations

import json
from pathlib import Path
import re
import unittest

REPO_ROOT = Path(__file__).resolve().parent.parent
PLUGIN_ROOT = REPO_ROOT / "plugins" / "dot-esim"
ESIM_TOOLS_PATH = REPO_ROOT / "dot" / "docs" / "esim-tools.json"
CHECKOUT_MCP_PATH = REPO_ROOT / "dot" / "server" / "checkout" / "mcp.ts"


class TestDotEsimAntigravityPlugin(unittest.TestCase):
    def test_workspace_plugins_json_registers_dot_esim(self):
        cfg_path = REPO_ROOT / ".agents" / "plugins.json"
        self.assertTrue(cfg_path.is_file())
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        entries = cfg.get("entries", [])
        self.assertTrue(any(e.get("path") == "plugins" for e in entries))
        self.assertTrue((PLUGIN_ROOT / "plugin.json").is_file())

    def test_plugin_manifest_conforms_to_antigravity_v1_schema(self):
        manifest = json.loads((PLUGIN_ROOT / "plugin.json").read_text(encoding="utf-8"))
        allowed_keys = {
            "$schema",
            "name",
            "displayName",
            "description",
            "version",
            "disabled",
            "logo",
            "suggestedPrompts",
            "skills",
            "author",
            "homepage",
            "repository",
            "license",
            "keywords",
            "extensions",
        }
        self.assertTrue(set(manifest.keys()).issubset(allowed_keys))
        self.assertEqual(manifest["$schema"], "https://antigravity.google/schemas/v1/plugin.json")
        self.assertEqual(manifest["name"], "dot-esim")
        self.assertRegex(manifest["name"], r"^[a-z0-9]+(-[a-z0-9]+)*$")
        self.assertRegex(manifest["version"], r"^\d+\.\d+\.\d+$")
        self.assertLessEqual(len(manifest["suggestedPrompts"]), 3)
        self.assertIsInstance(manifest["repository"], str)
        self.assertTrue(manifest["repository"].startswith("https://"))
        self.assertTrue((PLUGIN_ROOT / manifest["logo"]).is_file())

    def test_mcp_config_matches_live_esim_endpoint_and_oauth(self):
        mcp_cfg = json.loads((PLUGIN_ROOT / "mcp_config.json").read_text(encoding="utf-8"))
        self.assertIn("mcpServers", mcp_cfg)
        esim = mcp_cfg["mcpServers"]["esim"]
        self.assertEqual(esim["url"], "https://gorse.dotmobile.app/mcp/esim")
        # Checkout MCP rejects X-API-Key and uses mixed noauth + public PKCE OAuth
        self.assertNotIn("variables", esim)
        headers = {k.lower(): v for k, v in esim.get("headers", {}).items()}
        self.assertNotIn("x-api-key", headers)
        self.assertTrue(esim["oauth"]["clientId"])
        self.assertNotIn("clientSecret", esim["oauth"])

        # Cross-check against dot/server/checkout/mcp.ts
        mcp_ts = CHECKOUT_MCP_PATH.read_text(encoding="utf-8")
        self.assertIn("export const mcpPath='/mcp/esim';", mcp_ts)
        self.assertIn("https://antigravity.google/oauth-callback", mcp_ts)
        self.assertIn("https://antigravity.google.com/oauth/callback", mcp_ts)

    def test_skills_and_rules_align_with_esim_tool_contract(self):
        tools_spec = json.loads(ESIM_TOOLS_PATH.read_text(encoding="utf-8"))
        tool_names = {t["name"] for t in tools_spec}
        self.assertEqual(
            tool_names,
            {"get_products", "create_checkout", "get_order_status", "resend_access_email"},
        )

        skills_dir = PLUGIN_ROOT / "skills"
        skill_dirs = sorted(p for p in skills_dir.iterdir() if p.is_dir())
        self.assertEqual([d.name for d in skill_dirs], ["buy-dot-esim", "dot-esim-orders"])

        combined_docs = ""
        for sdir in skill_dirs:
            skill_md = sdir / "SKILL.md"
            self.assertTrue(skill_md.is_file())
            text = skill_md.read_text(encoding="utf-8")
            combined_docs += "\n" + text
            self.assertTrue(text.startswith("---\n"))
            frontmatter = text.split("---\n", 2)[1]
            name_match = re.search(r"^name:\s*([a-z0-9-]+)\s*$", frontmatter, re.MULTILINE)
            self.assertIsNotNone(name_match)
            self.assertEqual(name_match.group(1), sdir.name)
            self.assertIn("description:", frontmatter)

        # Every live tool from dot/docs/esim-tools.json should be covered across the skills
        for tool in tool_names:
            self.assertIn(tool, combined_docs)

        rules_file = PLUGIN_ROOT / "rules" / "AGENTS.md"
        self.assertTrue(rules_file.is_file())
        self.assertLess(rules_file.stat().st_size, 24000)

        readme_file = PLUGIN_ROOT / "README.md"
        self.assertTrue(readme_file.is_file())
        self.assertGreater(readme_file.stat().st_size, 100)

    def test_plugin_respects_dot_branding_boundaries(self):
        for path in PLUGIN_ROOT.rglob("*"):
            if path.is_file():
                content = path.read_text(encoding="utf-8").lower()
                self.assertNotIn("oxio", content, f"Forbidden upstream branding found in {path}")


if __name__ == "__main__":
    unittest.main()
