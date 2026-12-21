#!/usr/bin/env python3
"""
PII / secret audit for the DOTM Platform.

Static, pre-publish check that scans shipped source files for:
  1. Secrets / credentials sitting in the open (API keys, private keys,
     live payment keys, JSON web tokens, etc).
  2. Personal information in the open (personal-provider emails, phone
     numbers, ICCID/IMSI SIM identifiers, wallet addresses).
  3. HTTP routes that appear to serve user data without an authentication
     guard (reported as warnings by default; use --strict-auth to fail).

Only the Python standard library is used so it runs reliably during the
deploy build step. Exit code is non-zero when any ERROR-severity finding is
present, which blocks a publish. WARNINGS never change the exit code unless
--strict-auth promotes auth gaps to errors.

Usage:
    python scripts/pii_audit.py            # human-readable report
    python scripts/pii_audit.py --json     # machine-readable output
    python scripts/pii_audit.py --strict-auth  # fail on auth-coverage gaps

Maintain the allowlist in scripts/pii_audit_allowlist.json to mark
known-safe values (business phone, public contract address, placeholders).
"""

import argparse
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ALLOWLIST_PATH = os.path.join(ROOT, "scripts", "pii_audit_allowlist.json")

# Primary file enumeration uses `git ls-files`, so the audit scans exactly what
# is committed to the repo — the true definition of "in the open." This
# automatically respects .gitignore (skipping dependency dirs, `.local` agent
# scratch, and `attached_assets/` chat-upload dumps) while INCLUDING committed
# content like `.agents/`, `gstack/`, and `docs/`.
#
# EXCLUDE_DIRS below is only used by the os.walk fallback (when git is
# unavailable). It approximates .gitignore so the fallback does not blow up on
# dependencies or flag gitignored scratch files that never ship.
EXCLUDE_DIRS = {
    ".git", "node_modules", ".pythonlibs", ".cache", "__pycache__",
    ".local", "venv", ".venv", "env", "dist", "build",
    ".upm", ".config", ".pytest_cache", ".ruff_cache",
    ".replit_cache", ".uv", ".npm", "attached_assets",
}

# Files never scanned (they legitimately contain patterns / examples).
EXCLUDE_FILES = {
    os.path.join("scripts", "pii_audit.py"),
    os.path.join("scripts", "pii_audit_allowlist.json"),
}

# Only these text extensions are scanned.
TEXT_EXTS = {
    ".md", ".txt", ".rst", ".html", ".htm", ".js", ".jsx", ".ts", ".tsx",
    ".css", ".scss", ".json", ".yml", ".yaml", ".py", ".kt", ".kts",
    ".xml", ".sh", ".toml", ".cfg", ".ini", ".csv", ".env", ".properties",
    ".gradle", ".sql",
}

MAX_FILE_BYTES = 2_000_000  # skip anything larger; docs/source are small

# Substrings that mark a value as an obvious placeholder / example.
PLACEHOLDER_MARKERS = (
    "...", "xxx", "your_", "your-", "example", "placeholder", "redacted",
    "dummy", "sample", "changeme", "<", ">", "abc123", "spt_...", "whsec_...",
    "test_key", "fake", "todo", "notarealkey",
)


def _is_placeholder(value):
    low = value.lower()
    return any(marker in low for marker in PLACEHOLDER_MARKERS)


def _looks_like_placeholder_digits(digits):
    """True for obviously fake numeric strings: long zero runs, repeats,
    or simple ascending/descending sequences (test SIM ids, sample phones)."""
    if re.search(r"(\d)\1{5,}", digits):  # 6+ identical digits in a row
        return True
    if "0000000" in digits:
        return True
    if digits in ("1234567890", "12345678900", "1234567890000"):
        return True
    # ascending like 0123456789...
    if digits in "01234567890123456789" and len(digits) >= 10:
        return True
    return False


# --- Secret / PII patterns ---------------------------------------------------
# Each: (category, severity, compiled regex). Severity is "error" or "warning".
PATTERNS = [
    ("private_key", "error",
     re.compile(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----")),
    ("stripe_secret_key", "error", re.compile(r"\b(?:sk|rk)_live_[0-9A-Za-z]{20,}")),
    ("stripe_secret_test_key", "warning", re.compile(r"\b(?:sk|rk)_test_[0-9A-Za-z]{20,}")),
    ("stripe_webhook_secret", "error", re.compile(r"\bwhsec_[0-9A-Za-z]{20,}")),
    ("google_api_key", "error", re.compile(r"\bAIza[0-9A-Za-z_\-]{35}\b")),
    ("aws_access_key", "error", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("github_token", "error", re.compile(r"\bgh[pousr]_[0-9A-Za-z]{36,}\b")),
    ("slack_token", "error", re.compile(r"\bxox[baprs]-[0-9A-Za-z-]{10,}")),
    ("openai_key", "error", re.compile(r"\bsk-(?:proj-)?[0-9A-Za-z_\-]{32,}\b")),
    ("jwt", "error",
     re.compile(r"\beyJ[0-9A-Za-z_\-]{10,}\.eyJ[0-9A-Za-z_\-]{10,}\.[0-9A-Za-z_\-]{10,}")),
    ("email", "error",
     re.compile(r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b")),
    ("iccid_imsi", "error", re.compile(r"\b89\d{15,20}\b")),
    ("phone", "warning",
     re.compile(r"(?<![\w.])\+?1[ .\-]?\(?\d{3}\)?[ .\-]?\d{3}[ .\-]?\d{4}(?![\w.])")),
    ("eth_address", "warning", re.compile(r"\b0x[a-fA-F0-9]{40}\b")),
]

# Personal email providers — these in the open are treated as real PII.
PERSONAL_EMAIL_DOMAINS = {
    "gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com",
    "protonmail.com", "proton.me", "aol.com", "live.com", "msn.com",
    "ymail.com", "gmx.com", "mail.com",
}


def load_allowlist():
    default = {
        "allowed_values": [],
        "allowed_email_domains": [],
        "allowed_email_addresses": [],
        "ignore_paths": [],
    }
    if os.path.exists(ALLOWLIST_PATH):
        try:
            with open(ALLOWLIST_PATH, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            for key in default:
                if key in data and isinstance(data[key], list):
                    default[key] = data[key]
        except (ValueError, OSError) as exc:
            print(f"WARNING: could not read allowlist ({exc}); using empty allowlist",
                  file=sys.stderr)
    return default


def _normalize_phone(text):
    return re.sub(r"\D", "", text)


def _git_tracked_files():
    """Return repo-relative paths tracked by git, or None if git is unavailable.

    `git ls-files` respects .gitignore and lists only committed/staged files,
    which is exactly the set that is "in the open" (committed and shipped)."""
    import subprocess
    try:
        out = subprocess.run(
            ["git", "-C", ROOT, "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
            capture_output=True, timeout=30,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if out.returncode != 0:
        return None
    parts = out.stdout.decode("utf-8", "ignore").split("\0")
    files = [p for p in parts if p]
    return files or None


def _accept(rel):
    ext = os.path.splitext(rel)[1].lower()
    if ext not in TEXT_EXTS:
        return False
    if rel in EXCLUDE_FILES:
        return False
    full = os.path.join(ROOT, rel)
    try:
        if not os.path.isfile(full) or os.path.getsize(full) > MAX_FILE_BYTES:
            return False
    except OSError:
        return False
    return True


def iter_files():
    tracked = _git_tracked_files()
    if tracked is not None:
        for rel in tracked:
            if _accept(rel):
                yield os.path.join(ROOT, rel), rel
        return
    # Fallback: git unavailable — walk the tree, approximating .gitignore.
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in EXCLUDE_DIRS]
        for name in filenames:
            rel = os.path.relpath(os.path.join(dirpath, name), ROOT)
            if _accept(rel):
                yield os.path.join(ROOT, rel), rel


def _allowed(value, allow):
    if value in allow["allowed_values"]:
        return True
    # phone/number comparison ignores formatting
    norm = _normalize_phone(value)
    if norm and any(_normalize_phone(v) == norm for v in allow["allowed_values"]):
        return True
    return False


def scan_content(allow, strict_auth=False):
    findings = []
    ignore_paths = tuple(allow["ignore_paths"])
    allowed_domains = set(d.lower() for d in allow["allowed_email_domains"])
    allowed_emails = set(e.lower() for e in allow["allowed_email_addresses"])

    for full, rel in iter_files():
        if any(rel == p or rel.startswith(p.rstrip("/") + "/") for p in ignore_paths):
            continue
        try:
            with open(full, "r", encoding="utf-8", errors="ignore") as fh:
                lines = fh.readlines()
        except OSError:
            continue

        for lineno, line in enumerate(lines, start=1):
            for category, severity, rx in PATTERNS:
                for m in rx.finditer(line):
                    value = m.group(0)
                    if _is_placeholder(value):
                        continue
                    if _allowed(value, allow):
                        continue

                    if category == "email":
                        domain = value.split("@")[-1].lower()
                        if value.lower() in allowed_emails:
                            continue
                        if domain in allowed_domains:
                            continue
                        if domain not in PERSONAL_EMAIL_DOMAINS:
                            # non-personal domain (vendor / own domain) -> warn only
                            findings.append(_finding(
                                "warning", category, rel, lineno, value, line))
                            continue

                    if category in ("iccid_imsi", "phone"):
                        digits = _normalize_phone(value)
                        if _looks_like_placeholder_digits(digits):
                            continue

                    findings.append(_finding(severity, category, rel, lineno, value, line))
    return findings


def _finding(severity, category, rel, lineno, value, line):
    return {
        "severity": severity,
        "category": category,
        "file": rel,
        "line": lineno,
        "match": "[redacted]",
        "snippet": "[redacted]",
    }


# --- Endpoint auth-coverage check -------------------------------------------
AUTH_DECORATORS = (
    "firebase_admin_api_required", "firebase_auth_required", "enforce_user_scope",
    "firebase_admin_page_required", "require_group_membership", "require_auth",
    "require_admin_auth", "admin_required", "login_required",
)
# Auth signals that may appear inside a handler body instead of as a decorator.
AUTH_BODY_SIGNALS = (
    "verify_firebase_token", "verify_id_token", "enforce_user_scope",
    "require_admin_auth", "is_admin_user", "firebase_admin", "check_mcp_auth",
    "verify_mcp", "require_api_key", "authorization", "bearer",
    "current_user", "session.get('user", 'session.get("user',
    "session['user", 'session["user', "_require_", "abort(401", "abort(403",
)
# Route path fragments that indicate the endpoint serves user / personal data.
PII_ROUTE_HINTS = (
    "/api/user", "/api/users", "/profile", "/api/group", "/api/esim",
    "/api/line", "/api/lines", "/api/payment", "/api/wallet", "/api/invite",
    "/api/account", "/api/subscription", "/api/purchase", "/api/admin",
    "/api/beta", "/api/device", "/api/phone", "/api/managed-profile",
    "/api/notifications", "/api/insights", "/admin/",
)
# Explicitly public paths that should not be flagged even if they match hints.
PUBLIC_ROUTE_ALLOW = (
    "/api/catalog", "/api/layers", "/api/sensors", "/api/voice/health",
    "/admin/login",
)

ROUTE_FILES = ("main.py",)


def scan_routes(strict_auth=False):
    findings = []
    severity = "error" if strict_auth else "warning"
    for rel in ROUTE_FILES:
        full = os.path.join(ROOT, rel)
        if not os.path.exists(full):
            continue
        with open(full, "r", encoding="utf-8", errors="ignore") as fh:
            lines = fh.readlines()

        i = 0
        n = len(lines)
        while i < n:
            if "@app.route(" in lines[i]:
                path_m = re.search(r"@app\.route\(\s*[fr]?['\"]([^'\"]+)['\"]", lines[i])
                route_path = path_m.group(1) if path_m else "?"
                # collect decorators + find def line
                decorators = []
                j = i
                while j < n and not re.match(r"\s*def ", lines[j]):
                    dm = re.match(r"\s*@(\w+)", lines[j])
                    if dm:
                        decorators.append(dm.group(1))
                    j += 1
                    if j - i > 12:
                        break
                # capture a slice of the body to check for inline auth
                body = "".join(lines[j:min(j + 60, n)]).lower()

                is_pii = any(h in route_path for h in PII_ROUTE_HINTS)
                is_public = any(route_path.startswith(p) for p in PUBLIC_ROUTE_ALLOW)
                has_decorator = any(d in AUTH_DECORATORS for d in decorators)
                has_body_auth = any(sig in body for sig in AUTH_BODY_SIGNALS)

                if is_pii and not is_public and not has_decorator and not has_body_auth:
                    findings.append({
                        "severity": severity,
                        "category": "unauthenticated_pii_route",
                        "file": rel,
                        "line": i + 1,
                        "match": route_path,
                        "snippet": f"route {route_path} has no detected auth guard",
                    })
                i = j
            else:
                i += 1
    # Heuristic review only: a parent router can also enforce authorization.
    for folder, _, files in os.walk(os.path.join(ROOT, 'dot', 'server')):
        for filename in files:
            if not filename.endswith('.ts'):
                continue
            full = os.path.join(folder, filename)
            with open(full, encoding='utf8') as source:
                lines = source.readlines()
            for i, line in enumerate(lines):
                m = re.search(r'''\b(?:app|router)\.(?:get|post|patch|put|delete)\(\s*["']([^"']+)''', line)
                if not m or not re.search(r'/(?:users?|profile|addresses|billing|notifications|orders|subscribers?|esims?)(?:/|$)', m[1]):
                    continue
                handler = ''.join(lines[i:i+10]).split('});')[0]
                if not re.search(r'require\w+|assertBrandContext|ensure\w+|isAuthenticated|req\.user|getAuth\(|authorize\w*', handler):
                    findings.append(dict(category='unauthenticated_pii_route', severity=severity,
                        file=os.path.relpath(full, ROOT), line=i+1, match=m[1],
                        snippet='Review Express route and parent middleware for authorization'))
    return findings


def render_report(findings, as_json):
    errors = [f for f in findings if f["severity"] == "error"]
    warnings = [f for f in findings if f["severity"] == "warning"]

    if as_json:
        print(json.dumps({
            "ok": len(errors) == 0,
            "error_count": len(errors),
            "warning_count": len(warnings),
            "findings": findings,
        }, indent=2))
        return len(errors) == 0

    print("=" * 70)
    print("  DOTM PII / SECRET AUDIT")
    print("=" * 70)

    def _dump(items, label):
        print(f"\n{label}: {len(items)}")
        for f in items:
            print(f"  [{f['category']}] {f['file']}:{f['line']}")
            print(f"      match: {f['match']}")
            print(f"      >> {f['snippet']}")

    if errors:
        _dump(errors, "ERRORS (block publish)")
    if warnings:
        _dump(warnings, "WARNINGS (review, non-blocking)")

    print("\n" + "-" * 70)
    if errors:
        print(f"RESULT: FAIL — {len(errors)} error(s), {len(warnings)} warning(s).")
        print("Fix the errors above or add known-safe values to")
        print("scripts/pii_audit_allowlist.json, then re-run.")
    else:
        print(f"RESULT: PASS — 0 errors, {len(warnings)} warning(s).")
    print("-" * 70)
    return len(errors) == 0


def main():
    parser = argparse.ArgumentParser(description="PII / secret audit")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    parser.add_argument("--strict-auth", action="store_true",
                        help="treat unauthenticated PII routes as errors")
    parser.add_argument("--no-auth-check", action="store_true",
                        help="skip the route auth-coverage check")
    args = parser.parse_args()

    allow = load_allowlist()
    findings = scan_content(allow, strict_auth=args.strict_auth)
    if not args.no_auth_check:
        findings += scan_routes(strict_auth=args.strict_auth)

    ok = render_report(findings, args.json)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
