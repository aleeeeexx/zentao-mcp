@echo off
setlocal
if not defined LOCALAPPDATA exit /b 1
set "app=%LOCALAPPDATA%\zentao-mcp\app"
if not exist "%~dp0dist\zentao.cjs" (
  echo Run pnpm build in the zentao-mcp directory first.
  goto failed
)
if not exist "%app%\scripts" mkdir "%app%\scripts" || goto failed
if not exist "%app%\dist" mkdir "%app%\dist" || goto failed
copy /Y "%~dp0dist\zentao.cjs" "%app%\dist\zentao.cjs" >nul || goto failed
copy /Y "%~dp0scripts\zentao.ps1" "%app%\scripts\zentao.ps1" >nul || goto failed
if exist "%~dp0scripts\site.local.json" (
  copy /Y "%~dp0scripts\site.local.json" "%app%\scripts\site.local.json" >nul || goto failed
)
if /I "%~1"=="--probe" goto probe
pwsh.exe -NoProfile -File "%app%\scripts\zentao.ps1" -Setup
if errorlevel 1 goto failed
pause
exit /b 0
:probe
pwsh.exe -NoProfile -NonInteractive -File "%app%\scripts\zentao.ps1" -Probe
exit /b %errorlevel%
:failed
echo Setup failed. Check the messages above.
if /I not "%~1"=="--probe" pause
exit /b 1
