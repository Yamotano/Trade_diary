@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist ".env" (
  echo No .env file. Copy .env.example to .env.
  exit /b 1
)

where node >nul 2>nul
if %errorlevel%==0 (
  node --env-file=.env scripts\finam-sync.mjs --write >> finam-sync.log 2>&1
  exit /b %errorlevel%
)

set "DSH_NODE=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if exist "%DSH_NODE%" (
  "%DSH_NODE%" --env-file=.env scripts\finam-sync.mjs --write >> finam-sync.log 2>&1
  exit /b %errorlevel%
)

echo Node.js 24+ not found.
exit /b 1
