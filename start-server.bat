@echo off
title CARDFIRE server
cd /d "%~dp0"
echo Starting the CARDFIRE server...
echo.
start "" http://localhost:8080
node server\server.js
echo.
echo The server stopped. Press any key to close.
pause >nul
