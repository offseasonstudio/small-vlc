# Small València

Una mappa illustrata e viva di València: un modello 3D della città ridisegnato
tile per tile, con sopra trasporto, barche, aerei, meteo e traffico.

Il piano completo è in [PIANO-SMALL-VALENCIA.md](PIANO-SMALL-VALENCIA.md).

## Stato: Fase 1, pipeline di render — funzionante

La catena che va dai 3D Tiles ai tre passaggi di render è costruita e
verificata. Manca solo la chiave di Google per puntarla sulla città vera.

```bash
node src/cli.mjs grid        # la griglia di tile del chunk, senza renderizzare
node src/cli.mjs doctor      # verifica WebGL headless e la codifica dei dati
node src/cli.mjs usage       # quanto si è consumato della fascia gratuita
node src/cli.mjs render --synthetic --limit 3   # senza chiave, senza costi
node src/cli.mjs render --only 3_2              # dai 3D Tiles veri
node src/verify-cli.mjs      # GPU contro matematica CPU (città sintetica)
node src/crosscheck-cli.mjs  # height map contro depth map (dati veri)
npm test                     # 9 test sulla geometria
```

## Costi: come restare a zero

Google fattura i Photorealistic 3D Tiles per **root tileset request**, non per
tile scaricato. Una richiesta apre una sessione che vale circa tre ore.

> 30 tile in un'unica esecuzione = **1 evento**
> 1 tile trenta volte = **30 eventi**

La fascia gratuita dichiarata è 1.000 eventi al mese. `src/budget.mjs` tiene il
conto in `out/usage.json`, si azzera a inizio mese, e blocca a un tetto locale
di 300 (`--cap` per cambiarlo) **prima** che parta la richiesta.

La regola pratica: raggruppare sempre i tile in una sola esecuzione, e usare
`--synthetic` per tutto ciò che è sviluppo della pipeline, che non consuma nulla.

## Cosa produce

Per ogni tile, tre render dalla stessa geometria:

| passaggio | camera | cosa contiene | formato |
|---|---|---|---|
| `color`  | obliqua 45° | l'immagine che andrà al modello illustratore | PNG 2048 |
| `depth`  | obliqua 45° | `dot(mondo, fwd)` in cm: quanto è lontano ogni pixel | PNG 2048, senza perdite |
| `height` | dall'alto   | la quota del terreno in cm | PNG 2048, senza perdite |

`depth` e `height` sono **dati, non immagini**: niente antialiasing, niente
correzione colore, niente JPEG. Un pixel interpolato fra due valori codificati
non è una media, è un numero sbagliato.

`depth` serve a far scomparire un autobus dietro l'angolo di un edificio.
`height` serve a dare a ogni punto di strada la sua quota vera: senza, le auto
del cavalcavia camminano sopra gli alberi.

## Verifiche sui dati veri di València

La copertura di Google su Ciutat Vella è **ottima**: mesh dettagliata, si
riconoscono la Plaça Redona, i campanili, i pannelli solari sui tetti. Ogni
tile carica 166–275 tile di mesh e pesa ~11 MB.

Controllo incrociato height map contro depth map, su **10.500 punti a terra**
in 6 tile, nella direzione in cui il progetto lo userà davvero (da una
posizione nota a terra verso lo schermo):

| esito | quota | significato |
|---|---|---|
| coincide | 60,1% | la superficie è visibile e le due mappe concordano |
| occluso | 37,8% | qualcosa davanti: **è l'occlusione che funziona** |
| bordo | 1,88% | sul filo di una grondaia, entro 2 px la profondità torna |
| **impossibile** | **0,16%** | 17 punti su 10.500 |

Le quote lette danno il centro storico a **14 m sul livello del mare**, che è
il valore reale: la height map è corretta in assoluto, non solo coerente con
sé stessa.

**Il residuo 0,16% ha una causa identificata**: la height map è renderizzata a
0,25 m/px e quella obliqua a 0,141 m/px, quindi il renderer sceglie livelli di
dettaglio diversi per le due e le mesh differiscono di poco. Si chiude portando
`metersPerTile` della griglia nadir da 512 a 288, così le due risoluzioni
coincidono. Costa più tile di height map, che però stanno nella stessa sessione.

## Verifiche sulla pipeline

- **WebGL headless con GPU vera** (ANGLE Metal, M1 Pro), non software.
- **Codifica byte-esatta**: 12,34 m scritti e riletti come 12,34 m.
- **GPU e CPU concordano**: il depth renderizzato coincide con `geo.mjs` entro
  1–13 cm sulle superfici visibili.
- **La corsa all'avvio della sessione è chiusa**: il primo tile di ogni
  sessione usciva nero. `loadProgress` vale 1 anche quando non è ancora
  partito niente, quindi l'attesa credeva di aver finito. Ora si aspetta la
  radice del tileset e si pretende che qualcosa sia davvero visibile.
- **L'occlusione funziona**: il terreno sotto la torre risulta nascosto da
  33,3 m di torre davanti, invece di essere letto come visibile.
- **Height map**: legge 0,00 m sul terreno e fino a 48 m sui tetti.
- **La proprietà dei 45°**: la cima di una torre di 51 m cade 361 px più in
  alto della sua base, e 51 × sin45° = 36,1 m = 361 px.

## Ciutat Vella, il primo chunk

```
mappa       18.816 × 13.440 px  (1,88 × 1,34 km)  = 0,25 gigapixel
tile        2.880 px disegnati, 2.048 renderizzati, 192 px di sovrapposizione
            288 m di terreno per tile
griglia     7 × 5 celle -> 30 tile dentro l'area
height map  5 × 5 = 25 tile a 0,25 m/px
```

## Decisioni già prese, e perché contano

Sono in `config/city.json`. Le prime tre sono **irreversibili**: cambiarle dopo
i primi tile disegnati significa ridisegnare tutto.

- **azimuth 315°** — la camera guarda a nord-ovest, quindi sta a sud-est: il
  mare e il porto in primo piano, la città vecchia oltre.
  *Da confermare guardando i primi render veri, prima di disegnare.*
- **tilt 45°** — l'inclinazione isometrica classica. A 45°, salire di un metro e
  allontanarsi di un metro spostano un punto della stessa quantità sullo
  schermo: è la ragione per cui serve la height map.
- **mpp 0,1** — 10 pixel per metro sulla mappa disegnata.
- **ancora 39,4740 / −0,3770** — fra il Mercat Central e la Catedral.

## Struttura

```
config/city.json      la configurazione, e i chunk da disegnare
src/geo.mjs           la proiezione: WGS84 -> ECEF -> frame locale -> pixel. Il cuore.
src/grid.mjs          area geografica -> griglia di tile -> parametri camera
src/page/scene.mjs    la scena three.js dentro il browser headless
src/render.mjs        il driver Playwright: ciclo sui tile, scrittura su disco
src/verify.mjs        confronto fra GPU e matematica CPU
src/cli.mjs           grid | doctor | render
test/geo.test.mjs     8 test sulla geometria, compreso l'inverso della proiezione
out/<chunk>/          color/ depth/ height/ manifest.json report.json
```

Nessun render "di tutta la città" esiste da nessuna parte: ogni passaggio è un
tile piccolo, scritto subito su disco. È deliberato. I browser rimpiccioliscono
silenziosamente le immagini oltre una certa dimensione, e una height map
rimpicciolita non combacia più con il disegno.

## Attenzione: la licenza dei 3D Tiles di Google

Le [Map Tiles API Policies](https://developers.google.com/maps/documentation/tile/policies)
vietano testualmente quasi tutti i passaggi di questa pipeline:

> "Don't create content based on Google Maps Content." … "don't trace or digitize
> features from satellite imagery, build 3D or terrain models"

> "You may not use Map Tiles API for any non-visualization use cases, such as:
> Image analysis / Machine interpretation / Object detection or identification /
> Geodata extraction or resale / Offline uses, including for any of the above"

Guardare la città nel renderer è l'uso previsto. Salvare i render, darli a un
modello immagine, pubblicare il derivato ed estrarne mappe di quota non lo è.
Google rimanda a **contact Sales** per un "custom licensing".

L'alternativa è nella **Fase 1-bis** del piano: PNOA-LiDAR lotto VAL + MDT02 +
ortofoto ICV 2025 a 15 cm + volumetrie Catastro, tutto **CC BY 4.0**, gratuito,
derivati permessi. La pipeline costruita qui non cambia: cambia solo da dove
arriva la geometria.

## Il prossimo passo

Qualunque strada si scelga, una **API key di Google con il Map Tiles API
abilitato** serve per il controllo della Fase 0 — guardare la copertura e la
qualità della mesh su València, che è l'uso di visualizzazione previsto.
In `.env.local`:

```
GOOGLE_MAPS_API_KEY=...
```

Poi:

```bash
node src/cli.mjs render --limit 2 --passes color
```

Due tile sul centro storico: bastano a vedere se la mesh di Google su València
regge, e a confermare l'azimuth. Da lì si decide se proseguire così o passare al
piano B (ortofoto comunale 2025 + LiDAR ICV + volumetrie Catastro).

## Attribuzioni dovute

- Google Photorealistic 3D Tiles: l'attribuzione va mostrata nel viewer.
- Dati del geoportale dell'Ajuntament de València: CC BY 4.0.

## Fase 2 — prova di stile (8 dicembre 2026)

Tre modelli image-to-image sullo stesso tile reale (3_2, Plaza de la Reina), stesso
prompt, uscita 2048x2048 come il tile di partenza.

| modello | costo | allineamento bordi | scorrimento | giudizio |
|---|---|---|---|---|
| Nano Banana 2.1 | 0,077 $ | 92,5% | 2,0 px | **scelto** — tratto d'inchiostro netto, palette calda |
| Nano Banana Pro | 0,180 $ | 92,3% | 0,0 px | equivalente ma 2,3x il prezzo |
| Seedream 5.5 | 0,030 $ | 87,9% | 4,5 px | fedele ma quasi senza carattere illustrato |

Scelto **Nano Banana 2.1**: a parita' di fedelta' geometrica costa un terzo di Pro
e ha il tratto piu' deciso. Configurazione in `config/style.json`.

Lo scorrimento di 2 px a 2048 vale 28 cm sul terreno: trascurabile.

### La prova che conta davvero

Due tile adiacenti generati separatamente (3_2 e 4_2) descrivono lo stesso terreno
nei 137 px di sovrapposizione, senza essersi mai visti.

- differenza media fra i due disegni: 43,5 / 255
- differenza media fra le due foto di partenza: 9,9 / 255

Guardando `out/style-test/cucitura-zoom.jpg` si vede che **la struttura tiene**:
stessi tetti, stesso cortile, stessa macchia verde, stesse linee di colmo. Il
disaccordo e' quasi tutto di tono e di dettaglio inventato (finestre), non di
geometria.

Conseguenza per la Fase 3: prima della ricucitura serve una **normalizzazione del
colore** fra tile, altrimenti il taglio sul percorso di minimo disaccordo lavora
contro una differenza di palette che nessun taglio puo' nascondere.

### Costi

- Google Photorealistic 3D Tiles: 5 sessioni su 1000 gratuite mensili. **Zero.**
- Prova di stile (4 generazioni): **0,365 $**, saldo Flora rimasto **1,47 $**.
- Costo per tile illustrato: **0,077 $**. Ciutat Vella intera (30 tile): **2,31 $**.

Il saldo attuale non basta per l'intero chunk.

## Fase 3 — ricucitura (prova su due tile)

`src/stitch.mjs`. Due passaggi, in quest'ordine, e l'ordine conta.

**1. Normalizzazione del colore.** I due tile uscivano con luminosita' diverse:
A a L 58,8 e B a L 49,2 in Lab. Quasi dieci punti di L sono uno stacco che si
vede a occhio. Trasferimento alla Reinhard: media e deviazione standard di ogni
canale Lab portate su un bersaglio comune (la media dei tile). Con 30 tile il
bersaglio si calcola una volta su tutti.

**2. Taglio sul percorso di minimo disaccordo.** Programmazione dinamica nella
striscia di sovrapposizione: per ogni riga si sceglie la colonna dove i due
disegni si somigliano di piu', potendo spostarsi di un pixel per riga. Poi una
sfumatura di soli 14 px. Una dissolvenza larga sdoppierebbe ogni dettaglio.

Disaccordo medio nella sovrapposizione (0-255):

| | |
|---|---|
| grezzo | 42,5 |
| dopo la correzione del colore | 35,5 |
| **lungo il taglio scelto** | **11,4** |
| fra le due foto di partenza | 9,9 |

Il taglio serpeggia fra la colonna 49 e la 181 della striscia da 192: cerca
davvero il percorso buono invece di tagliare dritto. Confronto visivo in
`out/style-test/giunta-confronto.jpg`: a sinistra la giunta netta senza
correzione, a destra il risultato. La giunta non si trova.

**Piramide Deep Zoom**: `out/viewer/`, 14 livelli, 365 tile, 7,1 MB per questi
due tile di citta'. Visualizzatore OpenSeadragon in `out/viewer/index.html`.

```
node src/serve.mjs     # poi http://localhost:8731
```

## Nano Banana gratis? No

Verificato sulle pagine ufficiali di Google (ai.google.dev reindirizza ora a
aistudio.google.com/docs/pricing e /docs/rate-limits).

**Nessun modello di generazione immagini della Gemini API ha una fascia
gratuita.** Nella tabella dei prezzi la cella "Free Tier" di tutti e sei i
modelli immagine dice "Not available"; nella pagina dei limiti, la riga Free di
`gemini-nano-banana-3` dice "Not supported" su RPM, TPM e RPD. La fascia
gratuita esiste solo per i modelli di testo. L'app Gemini per il consumatore da'
due o tre richieste Nano Banana Pro al giorno, ma e' uso manuale, non API.

Quello che pero' si puo' fare: **andare diretti a Google invece che via Flora**,
con lo stesso modello.

| via | costo per tile a 2K | Ciutat Vella (30 tile) |
|---|---|---|
| Flora, Nano Banana 2.1 | 0,077 $ | 2,31 $ |
| Google diretto, `gemini-nano-banana-2.1` | ~0,050 $ | ~1,51 $ |
| Google diretto, **Batch** | ~0,025 $ | **~0,76 $** |
| locale sul Mac (SDXL + ControlNet) | 0 $ | 0 $, ma ore di calcolo |

Il Batch dimezza il prezzo e per noi va benissimo: non ci serve la risposta in
tempo reale, i tile si generano una volta sola.

**La via veramente gratuita** e' locale: M1 Pro, 16 GB, GPU 16 core. SDXL con
ControlNet guidato dalle mappe di profondita' che abbiamo gia' renderizzato.
Costo zero, ma stile piu' debole di Nano Banana e qualche minuto per tile.

## Generazione diretta su Google (Batch)

`src/gemini.mjs` + `src/gemini-cli.mjs`. Comandi: `probe`, `one [tile]`, `batch`,
`fetch`. Prompt e parametri vengono da `config/style.json`, quindi lo stile resta
quello approvato.

Stato: **chiave valida, servizio abilitato, modelli presenti**
(`gemini-nano-banana-2.1` e `gemini-nano-banana-3` fra gli altri), ma la
generazione risponde **HTTP 402 — "Your prepayment credits are depleted"**.
Il progetto e' a credito prepagato con saldo zero. Serve una ricarica prima di
poter generare. Il batch dei 28 tile costa circa 0,70 $.

Da decidere quando ci sara' credito: Nano Banana **2.1** (quello della prova di
stile approvata) oppure **3** (quello che Google consiglia e che usa negli
esempi Batch). Stesso prezzo. Si fa un tile con ciascuno, ~0,10 $, e si sceglie
guardando.

## Ricucitura dell'intero chunk

`src/stitch-chunk.mjs` + `src/stitch-chunk-cli.mjs`. Collaudata sui 30 tile
fotografici: **69 secondi** per l'intera Ciutat Vella.

```
node --max-old-space-size=8192 src/stitch-chunk-cli.mjs --pass illustrated
```

Tre scelte che la reggono:

1. **Il colore prima.** Bersaglio comune calcolato su tutti i tile. Sui tile
   fotografici la luminosita' andava da L 22,3 a L 32,7: dieci punti di scarto
   anche fra foto, figurarsi fra disegni.

2. **Ogni tile sfuma solo verso i vicini gia' dipinti**, sinistra e sopra, e
   resta opaco verso quelli che arriveranno. Si dipinge in ordine di riga e
   colonna. Se sfumassero entrambi i lati di una giunzione, la composizione
   "sopra" farebbe entrare il tile sottostante al quadrato e il fondo
   trasparirebbe: con questa regola viene esattamente A*a + B*(1-a).

3. **La mappa intera non sta mai in memoria.** Ogni tile diventa un PNG con
   canale alfa e la composizione la fa libvips a bande. In RGB sarebbero 758 MB.

Due trabocchetti trovati e risolti:
- i tile dell'ultima colonna e dell'ultima riga sbordano di 192 px oltre il
  frame: si compone sul rettangolo che li contiene e si ritaglia dopo, cosi' le
  coordinate restano quelle di `geo.mjs`;
- sharp applica `extract` **prima** di `composite` nella stessa catena, quindi
  i due passaggi vanno separati. Separarli evita anche di ricalcolare la
  composizione due volte.

Risultato sui tile fotografici: 48 giunzioni, disaccordo medio lungo i tagli
**3,3 / 255**, mappa 18816 x 13440, piramide di 16 livelli, 5294 tile, 102 MB.
Visualizzatore in `out/viewer-color/`.

---

## Fase 4 — la proiezione nel browser, e i bus vivi

Il viewer sta in `src/viewer/` (servito a caldo da `src/serve.mjs`, che fa anche
da proxy sul feed EMT). I dati che carica li produce `node src/viewer-data-cli.mjs`:

| file | cosa | peso |
|---|---|---|
| `geo.json` | il frame serializzato, copiato dal manifest senza ricalcolarlo | 1 KB |
| `ground.bin` | quota del suolo, griglia da 8 m, Uint16 in decimetri | 182 KB |
| `depth.bin` | profondita' per pixel di mappa, un campione ogni 12 px | 3,3 MB |

### Perche' la quota del suolo non si puo' saltare

A Ciutat Vella il terreno sta fra 55 e 70 m **ellissoidici** (il geoide qui e' a
~49 m: 15 m di quota topografica fanno ~64 m qui dentro). Con la vista a 45
gradi un metro di quota vale 7,1 px, quindi un veicolo messo a quota 0 finisce
440 px piu' in la': mezzo isolato, dentro gli edifici.

Il suolo si ricava dal passaggio height, che e' una **superficie** (i tetti), non
un terreno. Due passaggi: una cella e' "suolo visibile" se e' piatta *e* il suo
minimo e' vicino al minimo dei dintorni (la planarita' da sola non basta, un
tetto piano e' piatto quanto una piazza); le altre si interpolano. Un primo
tentativo col minimo morfologico erodeva il suolo di 3,7 m, misurati.

### Come si verifica che un punto cade dove deve

`node src/probe-cli.mjs` e' il righello. Usa le 2.126 frecce di senso di marcia
del comune, rilevate e per definizione in mezzo alla carreggiata, e misura:

- **in pianta**, campionando il render nadir alla sua risoluzione vera: i punti
  stanno 1,5 m sopra il suolo contro 8,8 m di un punto a caso, e lo scostamento
  migliore e' **(0, 0)**, cercato a ±32 m;
- **in schermo**, contro il passaggio depth: il minimo sta a **1,4 m**.

`node src/landmarks-cli.mjs` fa la controprova visiva sui monumenti. Attenzione a
come si legge: uno scarto *coerente in direzione* e' un errore di proiezione, uno
scarto *casuale* sono le coordinate del landmark a essere imprecise.

### Il feed EMT, e due cose che non dice

- **Il `gid` non persiste** fra due refresh (misurato: 0 su 72 in comune). L'identita'
  dei veicoli va inseguita: stessa linea e verso, il piu' vicino entro la distanza
  che un bus puo' aver percorso. Su dati veri appaia 16 bus su 19, con velocita'
  mediana 8,8 km/h.
- **L'orologio e' intermittente**: a volte giusto, a volte un'ora avanti (ora locale
  scritta come UTC). Non si corregge di un'ora fissa: si stima lo scarto a ogni
  richiesta dal timestamp piu' fresco, e l'HUD lo dichiara con un asterisco.
- La geometria e' in **EPSG:25830** (ETRS89 / UTM 30N), non in lat/lon.

### L'occlusione non e' un ornamento

Il **71%** dei bus ha un edificio davanti. Non e' una tolleranza sbagliata — i bus
piu' visibili stanno a 0,5 m dalla superficie, cioe' esattamente in strada — e' la
geometria: a 45 gradi un palazzo di 18 m nasconde una striscia di 18 m, e le
strade di Ciutat Vella sono piu' strette. Senza il confronto col depth i bus si
vedono attraverso i palazzi. Il fantasma non scende sotto 0,22 perche' con
l'occlusione piena il layer sarebbe quasi vuoto.

### Cosa manca ancora a questo layer

- i bus interpolano in **retta**, quindi in curva tagliano: servono i tracciati
  per linea (layer `Ruta` del geoportale);
- niente metro/tram FGV (non c'e' il live), niente Valenbisi, niente traffico.
