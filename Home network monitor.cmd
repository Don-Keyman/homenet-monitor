@echo off
rem Double-click to use the monitor without typing a command: the first time it opens setup in the browser, after that
rem it starts the monitor if it is not running and opens the page.
rem shortcut: it looks for the page on the default port 8787; change it everywhere below if you set another port.
setlocal
title Home network monitor
cd /d "%~dp0"
where node >nul 2>nul || (
  echo This needs Node.js 22.13 or newer. Get it from https://nodejs.org and double-click this file again.
  pause & exit /b 1
)
rem A monitor that already answers is never started a second time.
curl.exe -s -o nul -m 3 http://localhost:8787/ && (start "" http://localhost:8787/ & exit /b 0)
if defined NETMON_HOME (set "NM_HOME=%NETMON_HOME%") else (set "NM_HOME=%LOCALAPPDATA%\homenet-monitor")
if not exist "%NM_HOME%\config.json" goto first
node bin\netmon.js start --background
curl.exe -s -o nul -m 3 --retry 5 --retry-connrefused --retry-delay 1 http://localhost:8787/ || goto down
start "" http://localhost:8787/
exit /b 0
:first
rem The last screen of setup opens the page itself, so it is not opened a second time here.
node bin\netmon.js setup screens
rem Setup that was closed before its save button leaves no settings, so there is no monitor to look for.
if not exist "%NM_HOME%\config.json" goto unsaved
curl.exe -s -o nul -m 3 --retry 5 --retry-connrefused --retry-delay 1 http://localhost:8787/ || goto down
echo.
echo The monitor is running. Its page is http://localhost:8787
echo Read the lines above, then press any key to close this window.
pause >nul
exit /b 0
:unsaved
echo Nothing was saved, so setup is not done. What it said is above. To run setup, double-click this file again.
pause
exit /b 1
:down
echo The monitor is not running, so there is no page to open. What it said is above. To start it, double-click this file again.
pause
