const fs = require('fs');
const path = require('path');

const appData = process.env.APPDATA;
const startupDir = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');

// 專案資料夾以這支程式的位置為準：新電腦放在 Desktop\AI_Application\WordWar_News，寫死 %USERPROFILE%\Desktop\WordWar_News 會找不到（2026-12-08）
// 注意：新電腦已改用工作排程器 WordWar_Bot_Watchdog 在登入時啟動；兩者並存也只會跑一個看門狗（watchdog.lock），但不必兩個都裝
const projectDir = path.resolve(__dirname, '..');
const lines = dir => [
  '@echo off',
  'chcp 65001 > nul',
  `cd /d "${dir}"`,
  `start "" /min powershell -ExecutionPolicy Bypass -WindowStyle Hidden -File "${dir}\\bot_watchdog.ps1"`,
  ''
].join('\r\n');

// 1. 專案裡的捷徑：用 %~dp0（批次檔自己的位置），資料夾搬家也能用
const localBat = path.join(projectDir, 'Start_WordWar_Bot_Watchdog.bat');
fs.writeFileSync(localBat, lines('%~dp0.').replace('"%~dp0.\\bot_watchdog.ps1"', '"%~dp0bot_watchdog.ps1"'), 'utf8');
console.log('[SUCCESS] Created local batch file:', localBat);

// 2. 開機啟動資料夾：放在使用者的啟動資料夾，只能寫絕對路徑
const startupBat = path.join(startupDir, 'Start_WordWar_Bot_Watchdog.bat');
fs.writeFileSync(startupBat, lines(projectDir), 'utf8');
console.log('[SUCCESS] Installed batch file to Startup folder:', startupBat);

// 3. Remove deprecated WordWar_News.vbs from Startup if present
const deprecatedVbs = path.join(startupDir, 'WordWar_News.vbs');
if (fs.existsSync(deprecatedVbs)) {
  fs.unlinkSync(deprecatedVbs);
  console.log('[SUCCESS] Removed non-working WordWar_News.vbs from Startup.');
}

console.log('[INSTALLATION COMPLETE] WordWarNews auto-start configuration successfully updated.');
