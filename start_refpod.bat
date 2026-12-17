@echo off
chcp 65001 >nul
title RefPod
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [RefPod] Node.js was not found.
  echo  Please install Node.js 22.5 or newer from https://nodejs.org
  echo  and double-click start_refpod.bat again.
  echo.
  pause
  exit /b 1
)

node -e "const v=process.versions.node.split('.').map(Number); process.exit(v[0]>22||v[0]===22&&v[1]>=5?0:1)"
if errorlevel 1 (
  echo.
  echo  [RefPod] Node.js 22.5 or newer is required.
  echo  Please install the latest LTS version from https://nodejs.org
  echo  and double-click start_refpod.bat again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\express\package.json" (
  echo.
  echo  [RefPod] First run: installing required packages...
  echo  Please wait a moment. Internet connection is required.
  echo.
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo  [RefPod] Package installation failed. Check your internet connection and try again.
    echo.
    pause
    exit /b 1
  )
)

echo.
echo  [RefPod] Starting RefPod...
echo  Your browser will open automatically in a moment.
echo  Close this window or press Ctrl+C to stop the server.
echo.
set "OPEN_BROWSER=1"
node --disable-warning=ExperimentalWarning server\index.js

if errorlevel 1 (
  echo.
  echo  [RefPod] The server stopped unexpectedly. See the error message above.
  echo.
  pause
)
