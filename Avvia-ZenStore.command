#!/bin/bash
# Launcher Zen-Store per macOS — doppio click nel Finder.
# (Su Windows usa invece Avvia-ZenStore.bat)

cd "$(dirname "$0")" || exit 1

echo ""
echo "  ============================================"
echo "    Zen-Store - avvio gestionale cassa"
echo "  ============================================"
echo ""

# --- Node.js installato? ---
if ! command -v node >/dev/null 2>&1; then
  echo "  [ERRORE] Node.js non è installato su questo Mac."
  echo ""
  echo "  Installalo da https://nodejs.org (versione LTS, minimo 22.5)"
  echo "  oppure con Homebrew:  brew install node"
  echo ""
  read -n 1 -s -r -p "  Premi un tasto per chiudere..."
  exit 1
fi

# --- Versione abbastanza recente? (node:sqlite richiede Node 22.5+) ---
if ! node -e "require('node:sqlite')" >/dev/null 2>&1; then
  echo "  [ERRORE] La versione di Node.js è troppo vecchia (serve 22.5+)."
  echo "  Versione attuale: $(node -v)"
  echo ""
  echo "  Aggiornala da https://nodejs.org (o: brew upgrade node) e rilancia."
  echo ""
  read -n 1 -s -r -p "  Premi un tasto per chiudere..."
  exit 1
fi

# --- Avvio: OPEN=1 apre il browser da solo quando il server è pronto ---
export OPEN=1
export PORT="${PORT:-4321}"

echo "  Avvio in corso... il browser si aprirà automaticamente."
echo "  Lascia questa finestra APERTA mentre usi Zen-Store."
echo ""

# Ciclo di avvio: se il server esce con codice 42 significa "aggiornamento installato,
# riavviami" (il codice nuovo è già sul disco). Con qualsiasi altro codice il ciclo termina.
while true; do
  node server.js
  CODE=$?
  export OPEN=0   # dopo il primo avvio non riaprire il browser
  if [ "$CODE" = "42" ]; then
    echo ""
    echo "  Aggiornamento installato — riavvio del programma..."
    echo ""
    continue
  fi
  break
done

echo ""
echo "  ============================================"
echo "    Server chiuso. Puoi chiudere la finestra."
echo "  ============================================"
read -n 1 -s -r -p "  Premi un tasto per chiudere..."
