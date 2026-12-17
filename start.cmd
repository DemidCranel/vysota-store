@echo off
setlocal
cd /d "%~dp0"
if exist "runtime\node.exe" (
    "runtime\node.exe" server.js --open
) else (
    where node.exe >nul 2>&1
    if errorlevel 1 (
        echo Download and extract Vysota-Windows-x64.zip to run without installing Node.js:
        echo https://github.com/DemidCranel/vysota-store/releases/latest/download/Vysota-Windows-x64.zip
        pause
        exit /b 1
    )
    node.exe server.js --open
)
if errorlevel 1 pause
