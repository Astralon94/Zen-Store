@echo off
setlocal enabledelayedexpansion
title Zen-Store - Arresto
chcp 65001 >nul
cd /d "%~dp0"

if "%PORT%"=="" set PORT=4321

echo.
echo   ============================================
echo     Zen-Store - arresto gestionale cassa
echo   ============================================
echo.

set FOUND=
rem Cerca il processo in ascolto (LISTENING) sulla porta di Zen-Store e lo termina.
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":%PORT% " ^| findstr "LISTENING"') do (
  if not "%%p"=="0" (
    set FOUND=1
    echo   Arresto di Zen-Store in corso ^(PID %%p^)...
    taskkill /PID %%p /F >nul 2>nul
  )
)

if not defined FOUND (
  echo   Nessun Zen-Store risulta in esecuzione sulla porta %PORT%.
  echo   ^(forse era gia' chiuso^)
) else (
  echo   ✓ Zen-Store fermato.
)

echo.
pause
