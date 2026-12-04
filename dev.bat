@echo off
setlocal
cd /d "%~dp0"

set "API_PORT=3100"
set "WEB_PORT=5173"

if not exist node_modules (
  echo Installing dependencies...
  call npm install || goto :fail
)

echo Building shared...
call npm run build --workspace=@pantry-pal/shared || goto :fail

echo Building backend...
call npm run build --workspace=@pantry-pal/api || goto :fail

echo Ensuring test account exists...
call node scripts\dev-seed.mjs || goto :fail

rem Servers inherit these. The API only accepts unsafe requests from PUBLIC_ORIGIN, so it must be the Vite dev origin.
set "PORT=%API_PORT%"
set "PUBLIC_ORIGIN=http://localhost:%WEB_PORT%"
set "API_PROXY_TARGET=http://127.0.0.1:%API_PORT%"

echo Starting backend on port %API_PORT%...
start "pantry-pal api" /d "%~dp0src\pantry-pal" cmd /k npm start

echo Starting frontend on port %WEB_PORT%...
start "pantry-pal web" /d "%~dp0src\pantry-pal.Frontend" cmd /k npm run dev -- --port %WEB_PORT% --strictPort

echo.
echo App:  http://localhost:%WEB_PORT%
echo API:  http://127.0.0.1:%API_PORT%
echo.
echo Login with:
echo   Email:    test@example.com
echo   Password: password123
echo.
echo Close the two server windows to stop.
timeout /t 4 /nobreak >nul
start "" "http://localhost:%WEB_PORT%"
exit /b 0

:fail
echo.
echo Setup failed. See the error above.
pause
exit /b 1
