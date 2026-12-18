@echo off
setlocal
cd /d "%~dp0"
if exist "%ProgramFiles%\Git\usr\bin\openssl.exe" set "PATH=%PATH%;%ProgramFiles%\Git\usr\bin"
where node >nul 2>&1 || (echo Install Node.js 24 first. & goto failed)
where openssl >nul 2>&1 || (echo Install OpenSSL 3 or Git for Windows first. & goto failed)
set "BROWSER=%~1"
if not defined BROWSER set "BROWSER=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist "%BROWSER%" if "%~1"=="" set "BROWSER=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"
if not exist "%BROWSER%" (echo Drag chrome.exe onto this script. & goto failed)
node tests\proxy.mjs "%BROWSER%"
if errorlevel 1 goto failed
echo PASS - all eight checks completed.
pause
exit /b 0
:failed
echo Tests did not complete successfully.
pause
exit /b 1
