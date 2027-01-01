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
    "scripts/frontend_cache.mjs",
    "scripts/builder_wait.ps1",
    "metadata.json",
    "public/favicon.svg",
]

INCLUDE_DIRS = [
    "src",
    "extension",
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


def build_extractor_ps_command() -> str:
    # Kept strictly free of double quotes ("), exclamation marks (!), and percent signs (%)
    # so cmd.exe passes it verbatim inside outer "..." without EnableDelayedExpansion issues.
    cmd = (
        "$ErrorActionPreference = 'Stop'; "
        "$lines = [System.IO.File]::ReadAllLines($env:MEMOR_BAT_PATH); "
        "$s = [Array]::IndexOf($lines, ':::PAYLOAD_START:::') + 1; "
        "$e = [Array]::IndexOf($lines, ':::PAYLOAD_END:::'); "
        "if ($s -le 0 -or $e -le $s) { throw 'Embedded payload markers missing' }; "
        "$sha = [System.Security.Cryptography.SHA256]::Create(); "
        "for ($i = $s; $i -lt $e; $i++) { "
        "$ln = $lines[$i]; "
        "if ([string]::IsNullOrWhiteSpace($ln)) { continue }; "
        "$p = $ln.Split('|', 3); "
        "$dest = Join-Path $env:MEMOR_BUILD_DIR ($p[0] -replace '/', '\\'); "
        "$dir = Split-Path $dest -Parent; "
        "if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }; "
        "$bytes = [Convert]::FromBase64String($p[2]); "
        "$w = $true; "
        "if (Test-Path -LiteralPath $dest) { "
        "$h = ([BitConverter]::ToString($sha.ComputeHash([System.IO.File]::ReadAllBytes($dest)))).Replace('-', '').ToLower(); "
        "if ($h -eq $p[1]) { $w = $false } "
        "}; "
        "if ($w) { [System.IO.File]::WriteAllBytes($dest, $bytes) } "
        "}"
    )
    for forbidden in ('"', "!", "%", "\n", "\r"):
        if forbidden in cmd:
            raise ValueError(f"Forbidden character {forbidden!r} in PowerShell command")
    return cmd


def build_bat_content() -> str:
    entries = collect_project_files()
    payload_lines = []
    for rel, raw, sha in entries:
        b64 = base64.b64encode(raw).decode("ascii")
        payload_lines.append(f"{rel}|{sha}|{b64}")

    frontend_inputs = [
        f"{rel}|{sha}"
        for rel, _, sha in entries
        if not rel.startswith(("src-tauri/", "extension/"))
    ]
    frontend_fingerprint = hashlib.sha256("\n".join(frontend_inputs).encode("utf-8")).hexdigest()
    payload_block = "\n".join(payload_lines)
    ps_cmd = build_extractor_ps_command()

    bat = f"""@echo off
setlocal EnableExtensions
title Memor - Portable Windows Builder

set "BUILD_DIR=%TEMP%\\memor_tauri_build"
set "DOWNLOADS_DIR=%USERPROFILE%\\Downloads"
set "MEMOR_BAT_PATH=%~f0"
set "MEMOR_BUILD_DIR=%BUILD_DIR%"
set "MEMOR_FRONTEND_FINGERPRINT={frontend_fingerprint}"

echo ================================================================
echo Memor - Portable Tauri v2 Windows Builder
echo ================================================================
echo Target build directory: %BUILD_DIR%

if not exist "%BUILD_DIR%" mkdir "%BUILD_DIR%"
if errorlevel 1 goto :fail_mkdir

echo [1/6] Extracting embedded source files...
powershell -NoProfile -ExecutionPolicy Bypass -Command "{ps_cmd}"
if errorlevel 1 goto :fail_extract

echo [2/6] Checking Node.js...
where node >nul 2>nul
if not errorlevel 1 goto :check_rust
echo [INFO] Node.js not found. Attempting installation via winget...
where winget >nul 2>nul
if not errorlevel 1 winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
set "PATH=%ProgramFiles%\\nodejs;%PATH%"
where node >nul 2>nul
if errorlevel 1 goto :fail_node

:check_rust
echo [3/6] Checking Rust toolchain...
where cargo >nul 2>nul
if not errorlevel 1 goto :check_msvc
echo [INFO] Rust toolchain not found. Attempting installation via winget...
where winget >nul 2>nul
if not errorlevel 1 winget install -e --id Rustlang.Rustup --accept-package-agreements --accept-source-agreements
set "PATH=%USERPROFILE%\\.cargo\\bin;%PATH%"
where cargo >nul 2>nul
if errorlevel 1 goto :fail_rust

:check_msvc
echo [4/6] Checking MSVC C++ Build Tools...
where cl >nul 2>nul
if not errorlevel 1 goto :build_app
set "VS_DIR="
if exist "%ProgramFiles(x86)%\\Microsoft Visual Studio\\Installer\\vswhere.exe" (
    for /f "usebackq delims=" %%V in (`"%ProgramFiles(x86)%\\Microsoft Visual Studio\\Installer\\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VS_DIR=%%V"
)
if defined VS_DIR if exist "%VS_DIR%\\VC\\Auxiliary\\Build\\vcvars64.bat" goto :load_vs_found
if exist "%ProgramFiles%\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat" goto :load_vs_bt64
if exist "%ProgramFiles(x86)%\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat" goto :load_vs_bt86
if exist "%ProgramFiles%\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat" goto :load_vs_comm
echo [WARN] MSVC C++ Build Tools not detected on PATH. Attempting winget install if needed...
where winget >nul 2>nul
if not errorlevel 1 winget install -e --id Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended" --accept-package-agreements --accept-source-agreements
goto :build_app

:load_vs_found
call "%VS_DIR%\\VC\\Auxiliary\\Build\\vcvars64.bat" >nul 2>nul
goto :build_app

:load_vs_bt64
call "%ProgramFiles%\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat"
goto :build_app

:load_vs_bt86
call "%ProgramFiles(x86)%\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat"
goto :build_app

:load_vs_comm
call "%ProgramFiles%\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat"

:build_app
pushd "%BUILD_DIR%"
if errorlevel 1 goto :fail_pushd

set "VITE_CONFIG_NATIVE_IGNORE_WARNING=true"
set "MEMOR_DESKTOP_BUILD=1"
set "CARGO_REGISTRIES_CRATES_IO_PROTOCOL=sparse"
set "CL=/MP"
if defined NUMBER_OF_PROCESSORS set "CARGO_BUILD_JOBS=%NUMBER_OF_PROCESSORS%"

if not exist "node_modules\\vite\\bin\\vite.js" goto :do_npm_install
if not exist "node_modules\\.memor_pkg.json" goto :do_npm_install
fc /b "package.json" "node_modules\\.memor_pkg.json" >nul 2>nul
if not errorlevel 1 goto :check_vite_cache

:do_npm_install
echo [5/6] Installing npm dependencies...
node scripts/frontend_cache.mjs invalidate
call npm install --ignore-scripts --legacy-peer-deps --no-audit --no-fund --prefer-offline
if errorlevel 1 goto :fail_npm
copy /Y "package.json" "node_modules\\.memor_pkg.json" >nul 2>nul
goto :vite_build

:check_vite_cache
node scripts/frontend_cache.mjs check
if errorlevel 1 goto :vite_build
echo [5/6] Reusing unchanged React frontend...
goto :cargo_build

:vite_build
echo [5/6] Building React frontend...
node scripts/frontend_cache.mjs invalidate
call npm run build
if errorlevel 1 goto :fail_vite
node scripts/frontend_cache.mjs save

:cargo_build
echo [6/6] Building Memor.exe with Cargo...
pushd "src-tauri"
if errorlevel 1 goto :fail_cargo
cargo build --release --features custom-protocol
if not errorlevel 1 goto :cargo_ok
echo [WARN] Online Cargo build failed, retrying with --offline...
cargo build --release --offline --features custom-protocol
if errorlevel 1 goto :fail_cargo_pop

:cargo_ok
popd

set "BUILT_EXE=%BUILD_DIR%\\src-tauri\\target\\release\\Memor.exe"
if not exist "%BUILT_EXE%" goto :fail_missing_exe

if not exist "%DOWNLOADS_DIR%" mkdir "%DOWNLOADS_DIR%"
set "DEST_EXE=%DOWNLOADS_DIR%\\Memor.exe"
if exist "%DOWNLOADS_DIR%\\Memor-new.exe" del /F /Q "%DOWNLOADS_DIR%\\Memor-new.exe" >nul 2>nul

tasklist /FI "IMAGENAME eq Memor.exe" 2>nul | find /I "Memor.exe" >nul
if not errorlevel 1 (
    echo [INFO] Closing running Memor.exe before replacing...
    taskkill /F /T /IM Memor.exe >nul 2>nul
    for /L %%I in (1,1,5) do (
        tasklist /FI "IMAGENAME eq Memor.exe" 2>nul | find /I "Memor.exe" >nul
        if not errorlevel 1 ping -n 2 127.0.0.1 >nul
    )
)

if not exist "%DEST_EXE%" goto :do_copy_exe
del /F /Q "%DEST_EXE%" >nul 2>nul
if exist "%DEST_EXE%" (
    taskkill /F /T /IM Memor.exe >nul 2>nul
    ping -n 2 127.0.0.1 >nul
    del /F /Q "%DEST_EXE%" >nul 2>nul
)
if exist "%DEST_EXE%" goto :fail_copy

:do_copy_exe
copy /Y "%BUILT_EXE%" "%DEST_EXE%" >nul
if errorlevel 1 goto :fail_copy
echo [DONE] Replaced %DEST_EXE% cleanly.

:refresh_icons
where ie4uinit.exe >nul 2>nul
if not errorlevel 1 ie4uinit.exe -show
title Memor - Portable Windows Builder
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts/builder_wait.ps1"
if errorlevel 1 pause
popd
exit /b 0

:fail_mkdir
echo [ERROR] Could not create build directory: %BUILD_DIR%
pause
exit /b 1

:fail_extract
echo [ERROR] Failed extracting embedded project files.
pause
exit /b 1

:fail_node
echo [ERROR] Node.js LTS is required. Install from https://nodejs.org and re-run.
pause
exit /b 1

:fail_rust
echo [ERROR] Rust (rustup/cargo) is required. Install from https://rustup.rs and re-run.
pause
exit /b 1

:fail_pushd
echo [ERROR] Could not switch to build directory: %BUILD_DIR%
pause
exit /b 1

:fail_npm
echo [ERROR] npm install failed.
popd
pause
exit /b 1

:fail_vite
echo [ERROR] Vite build failed.
popd
pause
exit /b 1

:fail_cargo_pop
popd
:fail_cargo
echo [ERROR] Cargo release build failed.
popd
pause
exit /b 1

:fail_missing_exe
echo [ERROR] Expected binary not found at %BUILT_EXE%
popd
pause
exit /b 1

:fail_copy
echo [ERROR] Could not copy built Memor.exe into %DOWNLOADS_DIR%
popd
pause
exit /b 1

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
