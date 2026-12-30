#!/usr/bin/env python3
"""Generate and verify self-contained build_memor_tauri.bat at repo root and public/."""

from __future__ import annotations

import argparse
import base64
import hashlib
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_ROOT = ROOT / "build_memor_tauri.bat"
OUT_PUBLIC = ROOT / "public" / "build_memor_tauri.bat"

INCLUDE_FILES = [
    "package.json",
    "index.html",
    "tsconfig.json",
    "vite.config.ts",
    "metadata.json",
    "public/favicon.svg",
]

INCLUDE_DIRS = [
    "src",
    "extension",
    "public/extension",
    "src-tauri",
]

SKIP_PARTS = {
    "node_modules",
    "dist",
    "target",
    ".git",
    ".playwright-cli",
}


def collect_project_files() -> list[tuple[str, bytes, str]]:
    files: dict[str, Path] = {}
    for rel in INCLUDE_FILES:
        p = ROOT / rel
        if p.is_file():
            files[rel.replace("\\", "/")] = p

    for d in INCLUDE_DIRS:
        base = ROOT / d
        if not base.exists():
            continue
        for p in sorted(base.rglob("*")):
            if not p.is_file():
                continue
            rel_parts = p.relative_to(ROOT).parts
            if any(part in SKIP_PARTS for part in rel_parts):
                continue
            if p.name.endswith(".test.ts") or p.name.endswith(".test.mjs"):
                continue
            rel = "/".join(rel_parts)
            files[rel] = p

    result = []
    for rel in sorted(files):
        raw = files[rel].read_bytes()
        sha = hashlib.sha256(raw).hexdigest()
        result.append((rel, raw, sha))
    return result


def build_extractor_ps_encoded() -> str:
    ps = """$ErrorActionPreference = 'Stop'
$batPath = $env:MEMOR_BAT_PATH
$buildDir = $env:MEMOR_BUILD_DIR
$lines = [System.IO.File]::ReadAllLines($batPath)
$start = [Array]::IndexOf($lines, ':::PAYLOAD_START:::') + 1
$end = [Array]::IndexOf($lines, ':::PAYLOAD_END:::')
if ($start -le 0 -or $end -le $start) {
  throw 'Embedded payload markers missing'
}
$sha256 = [System.Security.Cryptography.SHA256]::Create()
for ($i = $start; $i -lt $end; $i++) {
  $line = $lines[$i]
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $parts = $line.Split('|', 3)
  $rel = $parts[0]
  $expected = $parts[1]
  $b64 = $parts[2]
  $dest = Join-Path $buildDir ($rel -replace '/', '\\')
  $parent = Split-Path $dest -Parent
  if (-not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
  }
  $bytes = [Convert]::FromBase64String($b64)
  $writeFile = $true
  if (Test-Path -LiteralPath $dest) {
    $existing = [System.IO.File]::ReadAllBytes($dest)
    $hash = ([BitConverter]::ToString($sha256.ComputeHash($existing))).Replace('-', '').ToLower()
    if ($hash -eq $expected) { $writeFile = $false }
  }
  if ($writeFile) {
    [System.IO.File]::WriteAllBytes($dest, $bytes)
  }
}
"""
    return base64.b64encode(ps.encode("utf-16-le")).decode("ascii")


def build_bat_content() -> str:
    entries = collect_project_files()
    payload_lines = []
    for rel, raw, sha in entries:
        b64 = base64.b64encode(raw).decode("ascii")
        payload_lines.append(f"{rel}|{sha}|{b64}")

    payload_block = "\n".join(payload_lines)
    encoded_ps = build_extractor_ps_encoded()

    bat = f"""@echo off
setlocal EnableExtensions
title Memor - Portable Windows Builder

set "BUILD_DIR=%TEMP%\\memor_tauri_build"
set "DOWNLOADS_DIR=%USERPROFILE%\\Downloads"
set "MEMOR_BAT_PATH=%~f0"
set "MEMOR_BUILD_DIR=%BUILD_DIR%"

echo ================================================================
echo Memor - Portable Tauri v2 Windows Builder
echo ================================================================
echo Target build directory: %BUILD_DIR%

if not exist "%BUILD_DIR%" mkdir "%BUILD_DIR%"

powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand {encoded_ps}
if errorlevel 1 (
  echo [ERROR] Failed extracting embedded project files.
  pause
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
  echo [INFO] Node.js not found. Attempting installation via winget...
  where winget >nul 2>nul
  if not errorlevel 1 (
    winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  )
  set "PATH=%ProgramFiles%\\nodejs;%PATH%"
)
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js LTS is required. Install from https://nodejs.org and re-run.
  pause
  exit /b 1
)

where cargo >nul 2>nul
if errorlevel 1 (
  echo [INFO] Rust toolchain not found. Attempting installation via winget...
  where winget >nul 2>nul
  if not errorlevel 1 (
    winget install -e --id Rustlang.Rustup --accept-package-agreements --accept-source-agreements
  )
  set "PATH=%USERPROFILE%\\.cargo\\bin;%PATH%"
)
where cargo >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Rust (rustup/cargo) is required. Install from https://rustup.rs and re-run.
  pause
  exit /b 1
)

where cl >nul 2>nul
if errorlevel 1 (
  if exist "%ProgramFiles(x86)%\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat" (
    call "%ProgramFiles(x86)%\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat"
  ) else if exist "%ProgramFiles%\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat" (
    call "%ProgramFiles%\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat"
  ) else (
    echo [WARN] MSVC C++ Build Tools not detected on PATH. Attempting winget install if needed...
    where winget >nul 2>nul
    if not errorlevel 1 (
      winget install -e --id Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended" --accept-package-agreements --accept-source-agreements
    )
  )
)

pushd "%BUILD_DIR%"

if not exist "node_modules" (
  echo [INFO] Installing npm dependencies...
  call npm install --legacy-peer-deps --no-audit --no-fund
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    popd
    pause
    exit /b 1
  )
)

echo [INFO] Building React frontend...
call npm run build
if errorlevel 1 (
  echo [ERROR] Vite build failed.
  popd
  pause
  exit /b 1
)

echo [INFO] Building Memor.exe with Cargo...
pushd "src-tauri"
cargo build --release
if errorlevel 1 (
  echo [WARN] Online Cargo build failed, retrying with --offline...
  cargo build --release --offline
  if errorlevel 1 (
    echo [ERROR] Cargo release build failed.
    popd
    popd
    pause
    exit /b 1
  )
)
popd

set "BUILT_EXE=%BUILD_DIR%\\src-tauri\\target\\release\\Memor.exe"
if not exist "%BUILT_EXE%" (
  echo [ERROR] Expected binary not found at %BUILT_EXE%
  popd
  pause
  exit /b 1
)

if not exist "%DOWNLOADS_DIR%" mkdir "%DOWNLOADS_DIR%"
copy /Y "%BUILT_EXE%" "%DOWNLOADS_DIR%\\Memor.exe" >nul 2>nul
if errorlevel 1 (
  echo [WARN] Memor.exe is currently running. Writing Memor-new.exe instead...
  copy /Y "%BUILT_EXE%" "%DOWNLOADS_DIR%\\Memor-new.exe" >nul
)

where ie4uinit.exe >nul 2>nul
if not errorlevel 1 (
  ie4uinit.exe -show
)

echo [DONE] Output copied to %DOWNLOADS_DIR%\\Memor.exe
popd
pause
exit /b 0

:::PAYLOAD_START:::
{payload_block}
:::PAYLOAD_END:::
"""
    return bat.replace("\r\n", "\n").replace("\n", "\r\n")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="Verify bat files are up-to-date")
    args = parser.parse_args()

    expected = build_bat_content()

    if args.check:
        for p in (OUT_ROOT, OUT_PUBLIC):
            if not p.exists():
                print(f"Missing launcher: {p}")
                return 1
            actual = p.read_bytes().decode("utf-8")
            if actual != expected:
                print(f"Stale launcher detected: {p}")
                return 1
        print("Launcher sync check passed.")
        return 0

    OUT_PUBLIC.parent.mkdir(parents=True, exist_ok=True)
    OUT_ROOT.write_bytes(expected.encode("utf-8"))
    OUT_PUBLIC.write_bytes(expected.encode("utf-8"))
    print(f"Synchronized {OUT_ROOT.name} ({len(expected)} bytes) to root and public/.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
