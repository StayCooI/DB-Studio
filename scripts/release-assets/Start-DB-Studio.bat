@echo off
setlocal
chcp 65001 >nul
set "APP_ROOT=%~dp0"
if "%APP_ROOT:~-1%"=="\" set "APP_ROOT=%APP_ROOT:~0,-1%"
set "NODE_BIN=%APP_ROOT%\runtime\node.exe"
set "LAUNCHER=%APP_ROOT%\app\launcher.mjs"

net session >nul 2>&1
if "%ERRORLEVEL%"=="0" (
  echo [DB Studio] Loi bao mat: Khong chay DB Studio bang quyen Administrator.
  echo Vui long mo ung dung bang tai khoan nguoi dung binh thuong.
  pause
  exit /b 1
)

if not exist "%NODE_BIN%" (
  echo [DB Studio] Loi: Khong tim thay Node.js runtime tai "%NODE_BIN%".
  echo Vui long giai nen day du thu muc tu file ZIP phat hanh.
  pause
  exit /b 1
)

if not exist "%LAUNCHER%" (
  echo [DB Studio] Loi: Khong tim thay "%LAUNCHER%".
  echo Vui long giai nen day du thu muc tu file ZIP phat hanh.
  pause
  exit /b 1
)

"%NODE_BIN%" "%LAUNCHER%" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo [DB Studio] Ung dung da dung voi ma loi %EXIT_CODE%.
  pause
)
exit /b %EXIT_CODE%
