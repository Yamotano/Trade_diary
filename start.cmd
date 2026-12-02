@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Futures Journal MOEX

where node >nul 2>nul
if %errorlevel%==0 (
  node server.js
  goto :eof
)

set "DSH_NODE=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if exist "%DSH_NODE%" (
  "%DSH_NODE%" server.js
  goto :eof
)

echo Node.js 24+ not found. Install from https://nodejs.org
pause
