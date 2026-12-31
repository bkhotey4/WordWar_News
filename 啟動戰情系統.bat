@echo off
chcp 65001 >nul
title 全球戰情監控與Discord機器人
cd /d "%~dp0"

echo =========================================================
echo   WordWar_News 全球戰情監控系統正在啟動中...
echo =========================================================
echo.
rem 改由看門狗啟動網站與機器人（2026-12-08）：直接開 node 會和登入時自動啟動的看門狗重複，
rem 變成兩個機器人同時回應指令。看門狗只會有一個（watchdog.lock），已在執行時這裡什麼都不會多開。
echo 正在啟動看門狗（會自動開啟網站 http://localhost:3000 與 Discord 機器人，當掉時自動重開）...
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0bot_watchdog.ps1"

echo.
echo =========================================================
echo [OK] 已交給看門狗啟動，約 30 秒後完成
echo      - Web 戰情指揮中心: http://localhost:3000
echo      - Discord 機器人: WordWarNews#7102
echo      - 紀錄檔: logs\watchdog_ps.log
echo.
echo 如需停止服務，請執行 stop_services.bat
echo =========================================================
timeout /t 5
