@echo off
chcp 65001 >nul
title BMG Platform - Be My Guest Server
cd /d "%~dp0"
echo Starting BMG Platform (Guest + CRM)...
echo Close this window or press Ctrl+C to stop the server.
echo.
node server.js
pause
