@echo off
title CARDFIRE online
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo CARDFIRE needs Node.js. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)
node server\online.js
echo.
echo The server stopped. Press any key to close.
pause >nul
