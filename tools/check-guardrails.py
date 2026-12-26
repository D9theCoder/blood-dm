#!/usr/bin/env python3
"""Repository guardrails for blood-dm (LF endings, one version, AGENTS.md architecture rules)."""

import json
import os
import re
import subprocess
import sys

TEXT_EXTS = {
    ".blood", ".md", ".json", ".c", ".h", ".js", ".mjs", ".ts",
    ".ps1", ".css", ".html", ".yml", ".yaml", ".py", ".toml", ".sh",
}

FFI_ALLOWED_PKGS = {
    "disk/linux",
    "disk/win32",
    "ipc/linux",
    "ipc/win32",
    "power",
    "system/linux",
    "system/linux/desktop",
    "system/win32",
    "transport/curl",
    "smoke/ffi",
}

ALLOW_FFI_DEP_PKGS = FFI_ALLOWED_PKGS | {
    "app",
    "app/core",
    "cli",
    "host",
    "smoke/ui",
}


def tracked_files() -> list[str]:
    out = subprocess.run(
        ["git", "ls-files"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    return [p.replace("\\", "/") for p in out.splitlines() if os.path.isfile(p)]


def strip_blood_comments(text: str) -> str:
    lines = []
    for line in text.splitlines():
        idx = line.find("//")
        lines.append(line[:idx] if idx >= 0 else line)
    return "\n".join(lines)


def pkg_of(path: str) -> str:
    parts = path.split("/")
    if len(parts) >= 4 and parts[0] == "system" and parts[1] == "linux" and parts[2] == "desktop":
        return "system/linux/desktop"
    if len(parts) >= 3 and parts[1] in ("linux", "win32", "curl", "scripted", "core", "ffi", "ui"):
        return f"{parts[0]}/{parts[1]}"
    return parts[0]


VERSION_FILE = "engine/src/version.blood"


def version_errors() -> list[str]:
    found = re.search(r'^pub const VERSION: str = "(\d+\.\d+\.\d+)"$', open(VERSION_FILE, encoding="utf-8").read(), re.MULTILINE)
    if not found:
        return [f"No VERSION such as 0.6.0 in {VERSION_FILE}"]
    errors = []
    for path in ("extension/manifest.json", "extension/manifest.firefox.json"):
        version = json.load(open(path, encoding="utf-8")).get("version")
        if version != found[1]:
            errors.append(f"Version {version} in {path} differs from {found[1]} in {VERSION_FILE}")
    return errors


def main() -> int:
    errors: list[str] = []
    files = tracked_files()

    for path in files:
        ext = os.path.splitext(path)[1].lower()
        raw = open(path, "rb").read()

        # 1. Enforce LF line endings on all text/code files (including extensionless Linux helper scripts).
        if (ext in TEXT_EXTS or (ext == "" and path.startswith("tools/linux/"))) and b"\r\n" in raw:
            errors.append(f"CRLF line ending found in {path}")

        if path.startswith((".agents/", ".claude/")):
            continue

        text = raw.decode("utf-8", errors="replace")

        # 2. Blood architectural guardrails.
        if ext == ".blood":
            code = strip_blood_comments(text)
            pkg = pkg_of(path)
            base = os.path.basename(path)

            if base == "package.blood":
                if re.search(r"\ballow_ffi\s*:\s*true\b", code) and pkg not in ALLOW_FFI_DEP_PKGS:
                    errors.append(f"Disallowed allow_ffi: true in {path} (package '{pkg}')")
                if re.search(r'"tls"|"http/tls"|"pkg/tls"', code):
                    errors.append(f"Disallowed pkg/tls dependency in {path}")
            elif path != "workspace.blood":
                if pkg not in FFI_ALLOWED_PKGS:
                    if re.search(r"\bstd\.Unsafe\b", code):
                        errors.append(f"Disallowed std.Unsafe in safe package {path}")
                    if re.search(r"\bextern\s+service\b", code):
                        errors.append(f"Disallowed extern service in safe package {path}")
                    if re.search(r"^\s*ffi\s*:\s*Ffi\b", code, re.MULTILINE):
                        errors.append(f"Disallowed ffi: Ffi block in safe package {path}")

                # Never route external HTTPS through Blood's unaudited pkg/tls.
                if re.search(r"\b(?:pkg/tls|http\.tls|tls\.Client|tls\.connect)\b", code):
                    errors.append(f"Disallowed Blood TLS usage in {path}")

        # 3. Windows power guardrail: never use thread-affine SetThreadExecutionState.
        if path.startswith("power/") and ext in (".c", ".h", ".blood"):
            code = strip_blood_comments(text) if ext == ".blood" else text
            if "SetThreadExecutionState" in code:
                errors.append(f"Disallowed SetThreadExecutionState in {path}; use PowerCreateRequest/PowerSetRequest")

        # 4. Linux D-Bus guardrail: never block indefinitely on dbus_connection_read_write(..., -1).
        if ext in (".c", ".h") and re.search(r"\bdbus_connection_read_write(?:_dispatch)?\s*\([^,]+,\s*-1\s*\)", text):
            errors.append(f"Unbounded D-Bus wait (-1) in {path}; use a finite timeout")

        # 5. No Electron / Tauri / WebView2 wrappers.
        if os.path.basename(path) in ("package.json", "Cargo.toml"):
            if re.search(r"\b(electron|tauri|webview2)\b", text, re.IGNORECASE):
                errors.append(f"Disallowed web-wrapper dependency in {path}")

    # 5. The app, the CLI and the extension show one version.
    errors += version_errors()

    if errors:
        print(f"Guardrail check FAILED ({len(errors)} issue(s)):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print(f"Guardrail check PASSED ({len(files)} tracked files checked).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
