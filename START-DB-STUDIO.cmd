@echo off
setlocal DisableDelayedExpansion
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows-platform.ps1" Launch
set "DBSTUDIO_EXIT=%ERRORLEVEL%"
if not "%DBSTUDIO_EXIT%"=="0" pause
exit /b %DBSTUDIO_EXIT%
