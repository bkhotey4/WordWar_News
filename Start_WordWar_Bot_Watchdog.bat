@echo off
chcp 65001 > nul
cd /d "%~dp0"
start "" /min powershell -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0bot_watchdog.ps1"
