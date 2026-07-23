#!/bin/bash
# Arresto Zen-Store per macOS — doppio click nel Finder.
# (Su Windows usa invece Ferma-ZenStore.bat)

cd "$(dirname "$0")" || exit 1

PORT="${PORT:-4321}"

echo ""
echo "  ============================================"
echo "    Zen-Store - arresto gestionale cassa"
echo "  ============================================"
echo ""

# Trova il processo in ascolto sulla porta di Zen-Store.
PIDS=$(lsof -ti tcp:"$PORT" 2>/dev/null)

if [ -z "$PIDS" ]; then
  echo "  Nessun Zen-Store risulta in esecuzione sulla porta $PORT."
  echo "  (forse era già chiuso)"
else
  echo "  Arresto di Zen-Store in corso (PID: $PIDS)..."
  kill $PIDS 2>/dev/null
  sleep 1
  # Se resiste, forza la chiusura.
  RESTA=$(lsof -ti tcp:"$PORT" 2>/dev/null)
  if [ -n "$RESTA" ]; then
    echo "  Chiusura forzata..."
    kill -9 $RESTA 2>/dev/null
    sleep 1
  fi
  if [ -z "$(lsof -ti tcp:"$PORT" 2>/dev/null)" ]; then
    echo "  ✓ Zen-Store fermato."
  else
    echo "  ✗ Non sono riuscito a fermarlo: chiudi manualmente la finestra del server."
  fi
fi

echo ""
read -n 1 -s -r -p "  Premi un tasto per chiudere..."
echo ""
