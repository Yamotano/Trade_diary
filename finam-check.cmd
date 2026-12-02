@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Finam API check

if not exist ".env" (
  echo No .env file.
  echo Copy .env.example to .env and set FINAM_SECRET.
  pause
  exit /b 1
)

where node >nul 2>nul
if %errorlevel%==0 (
  node --env-file=.env scripts\finam-check.mjs
  pause
  goto :eof
)

set "DSH_NODE=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if exist "%DSH_NODE%" (
  "%DSH_NODE%" --env-file=.env scripts\finam-check.mjs
  pause
  goto :eof
)

echo Node.js 24+ not found.
pause
