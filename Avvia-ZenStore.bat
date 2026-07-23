@echo off
setlocal
title Zen-Store
chcp 65001 >nul
cd /d "%~dp0"

echo.
echo   ============================================
echo     Zen-Store - avvio gestionale cassa
echo   ============================================
echo.

rem --- Node.js installato? ---
where node >nul 2>nul
if errorlevel 1 (
  echo   [ERRORE] Node.js non e' installato su questo PC.
  echo.
  echo   Scaricalo da https://nodejs.org  ^(scegli la versione LTS, minimo 22.5^)
  echo   Poi rilancia questo file.
  echo.
  pause
  exit /b 1
)

rem --- Versione abbastanza recente? (node:sqlite richiede Node 22.5+) ---
node -e "require('node:sqlite')" >nul 2>nul
if errorlevel 1 (
  echo   [ERRORE] La versione di Node.js e' troppo vecchia.
  echo   Serve Node.js 22.5 o superiore. Versione attuale:
  node -v
  echo.
  echo   Aggiornalo da https://nodejs.org e rilancia questo file.
  echo.
  pause
  exit /b 1
)

rem --- Avvio: OPEN=1 fa aprire il browser da solo quando il server e' pronto ---
set OPEN=1
if not "%PORT%"=="" (echo   Porta: %PORT%) else set PORT=4321

echo   Avvio in corso... il browser si aprira' automaticamente.
echo   Lascia questa finestra APERTA mentre usi Zen-Store.
echo.

rem Ciclo di avvio: se il server esce con codice 42 (aggiornamento installato) si riavvia.
rem (%errorlevel% va letto PRIMA di altri comandi: "set" azzererebbe il codice)
:loop
node server.js
set CODE=%errorlevel%
set OPEN=
if "%CODE%"=="42" (
  echo.
  echo   Aggiornamento installato - riavvio del programma...
  echo.
  goto loop
)

echo.
echo   ============================================
echo     Server chiuso. Puoi chiudere la finestra.
echo   ============================================
pause
