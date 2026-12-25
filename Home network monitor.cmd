@echo off
rem Double-click to use the monitor without typing a command: the first time it runs setup, after that it starts
rem the monitor if it is not running and opens the page.
rem shortcut: it looks for the page on the default port 8787; change the three places below if you set another port.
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
if not exist "%NM_HOME%\config.json" (
  node bin\netmon.js setup
) else (
  node bin\netmon.js start --background
)
curl.exe -s -o nul -m 3 --retry 5 --retry-connrefused --retry-delay 1 http://localhost:8787/ && (start "" http://localhost:8787/ & exit /b 0)
echo The monitor is not running, so there is no page to open. What it said is above.
pause
