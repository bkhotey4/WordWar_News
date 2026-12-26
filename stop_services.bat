@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ===================================================
echo [WordWar_News] Stopping background services...
echo ===================================================

:: 先停看門狗（bot_watchdog.ps1，否則它 5 秒內就把機器人重開），再停機器人與網站（2026-12-08 修正：原本只停舊版 watchdog.js 與 bot.js）
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*WordWar_News*bot_watchdog.ps1*' -or $_.CommandLine -like '*watchdog.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and ($_.CommandLine -match 'src[/\]bot\.js' -or $_.CommandLine -match 'src[/\]server\.js') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1
del /q watchdog.lock bot.lock >nul 2>&1

echo [OK] All WordWar_News services stopped!
echo 要重新啟動：雙擊「啟動戰情系統.bat」，或登出再登入（工作排程器 WordWar_Bot_Watchdog 會自動啟動）
echo ===================================================
ping -n 3 127.0.0.1 >nul
