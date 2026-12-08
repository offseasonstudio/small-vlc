# Small València — piano operativo

> Analisi di smallsf.com (verificata il 2026-12-08) e piano per replicarlo su València.

---

## Parte 1 — Come è fatto Small SF (dati verificati, non dedotti)

### Lo stack, dall'ispezione diretta del sito

| Pezzo | Cosa usa |
|---|---|
| Hosting | **Vercel** (header `server: Vercel`, cache HIT) |
| Viewer gigapixel | **OpenSeadragon 5.0.1** da CDN |
| Formato tile | Piramide **Deep Zoom** (`map_files/`, tipico di `libvips dzsave`) |
| Canvas mappa | `172.440 × 128.880 px` = **~22 gigapixel** di spazio mappa |
| Tile CDN | dominio separato `tiles.smallsf.com` |
| Frontend | **JS puro, zero framework, zero bundler.** Un file per layer |
| Overlay | ~10 `<canvas>` 2D sovrapposti al viewer |
| Analytics | Seline |

I moduli JS sono questi, e sono la mappa mentale del progetto:

```
geo.js          proiezione: ECEF → world → camera, depth, mpp
ui.js           interfaccia (31 KB, il file più grosso)
transit.js      bus e tram live
traffic.js      simulazione auto
boats.js        AIS
planes.js       ADS-B
atmosphere.js   luce e cielo
lights.js       illuminazione notturna
fog.js          nebbia da satellite
buildings.js    edifici cliccabili
places.js       luoghi e ricerca
people.js       sprite animati (easter egg)
minimap.js      minimappa
events.js       eventi
moments.js      momenti/preset
lists.js        liste
tv.js           modalità tabellone partenze
sound.js        suoni di interazione
```

API proprie: `/api/vehicles`, `/api/boats`, `/api/planes`, `/api/visits`.
Config: `map.json` (dimensioni + URL tile), `geo.json` (matrici di proiezione, depth grid), `far.json` e `photo.json` (altri due livelli di piramide: vista lontana e foto), `landmarks.json` (52 luoghi con descrizione e webcam YouTube).

### Il metodo, dalla pagina /about

1. **Base 3D**: Google *Photorealistic 3D Tiles* (gli stessi scan di Google Earth), renderizzati in un **browser headless** con camera **ortografica** inclinata 45°, vista da sud-ovest. Niente prospettiva: strade parallele restano parallele.
2. **Griglia**: città tagliata in tile da 2048 px di render.
3. **Illustrazione**: ogni tile va a un modello immagine con prompt + **un tile già disegnato come style reference**, e torna a 2880 px. Primi ~300 tile con Higgsfield, il resto con **GPT Image 2**, dimensione massima e qualità alta (le qualità basse "inventano giardini che non esistono").
4. **Crescita**: a macchia d'olio da un punto centrale, in un unico pezzo connesso, a lotti di 15 tile.
5. **Cuciture**: nelle sovrapposizioni trova il **percorso dove i due disegni concordano di più** (in mezzo a una strada, lungo una grondaia), taglia lì e sfuma solo 14 px. Il cross-fade non funziona: raddoppia le auto parcheggiate.
6. **Vita sopra il disegno**: trasporto reale, barche AIS, aerei ADS-B, luce dal sole vero, nebbia da satellite NOAA, traffico **simulato** su 8.673 segmenti OSM con 1.562 semafori reali.
7. **Occlusione**: un **depth render** della città dice quanto è distante ogni pixel. Ogni veicolo confronta la sua sagoma col depth e si dissolve dove un edificio gli sta davanti. Griglia da 1,6 m da lontano, 28 cm da vicino.
8. **Height map**: ogni punto di strada ha la sua quota reale, letta da un render di altezza. Senza quella, le auto del cavalcavia camminano sugli alberi.

### Le tre cose che l'autore dice essere state difficili

Non il disegno. Queste:
- l'altezza delle strade sopraelevate;
- cosa sta davanti a un autobus;
- perché un tile di acqua aperta diventa una città immaginaria (GPT tratta il mare come tela bianca: i tile di sola acqua non vanno più al modello, ricevono un mare dipinto a mano).

---

## Parte 2 — València: cosa c'è davvero (verificato oggi)

Buona notizia: il geoportale comunale di València è un ArcGIS Server **aperto, senza API key e con CORS libero**. Ho interrogato gli endpoint uno per uno.

### Verificato funzionante

| Dato | Endpoint | Esito del test |
|---|---|---|
| **Posizione GPS bus EMT** | `EMT/Seguimiento_EMT/MapServer/384` ("Buses EMT") | ✅ **33 bus live adesso**, campi `linea`, `trayecto`, `fecha` (timestamp fresco), geometria puntuale |
| Bus per singola linea | stesso servizio, un gruppo di layer per linea (C1, C2, C3, 4…N10) | ✅ ~60 linee mappate, ognuna con Buses / Paradas / Ruta |
| **Semafori reali** | `OPENDATA/Trafico/MapServer/182` "Reguladores grupos semafóricos" | ✅ **1.072 regolatori** |
| **Sensi di marcia** | `.../201` "Sentidos circulación" | ✅ **11.277 segmenti** |
| **Stato traffico live** | `.../192` | ✅ **464 tratti**, aggiornato **ogni 3 minuti** (0 fluido → 3 chiuso) |
| Intensità traffico | `.../188` + spire elettromagnetiche `.../208` | ✅ conteggi veicoli reali |
| Velocità per strada | `.../223` | ✅ |
| Valenbisi live | `.../228` | ✅ aggiornato ogni 10 min: bici disponibili, posti liberi |
| Fermate EMT / stazioni FGV | `.../226`, `.../221`, `.../220` | ✅ statico |
| Telecamere traffico | `.../190` | ✅ |
| Edifici, assi strada, toponimi | `OPENDATA/UrbanismoEInfraestructuras` | ✅ cartografia base comunale |
| **Foto aerea 2025** | `FotoAerea_2025/MapServer` | ✅ ortofoto recentissima |

Licenza dei dati comunali: **CC BY 4.0** — attribuzione obbligatoria.

### Buchi confermati

- **Nessun GTFS-Realtime ufficiale** né per EMT né per FGV. Il layer 384 è la via praticabile, ma: **non c'è `vehicle_id` né `trip_id`**, quindi l'identità di ogni bus va ricostruita inseguendo i punti tra un refresh e l'altro. Rinfresco osservato ~30 s.
- Copertura parziale: 33 bus su una flota molto più grande. Vanno aggregati i layer per-linea per capire la copertura vera.
- **Metrovalencia/FGV live: non trovato.** Solo GTFS statico. Metro e tram andranno fatti come Small SF fa con i bus senza GPS: posizionati sulle **previsioni di orario**, non su GPS.
- Il portale `valencia.opendatasoft.com` risponde 404: è morto o spostato.

### Dove València batte San Francisco

1. **Lo stato del traffico in tempo reale su 464 tratti, ogni 3 minuti.** San Francisco non ce l'ha: Ari simula il traffico "a occhio" con curve di ora di punta. Tu puoi **pilotare la densità della simulazione col traffico vero**: se la Gran Via è congestionata adesso, sulla mappa è congestionata adesso. È il singolo miglioramento più forte rispetto all'originale, e costa poco.
2. **Il porto di València**, primo container del Mediterraneo: traffico AIS spettacolare, portacontainer enormi, ben più scenografico della baia di SF.
3. **Le spire elettromagnetiche**: conteggio veicoli reale per calibrare la simulazione.
4. **Valenbisi**: stazioni che si svuotano e si riempiono, un layer vivo che SF non ha.
5. **Soggetti da disegnare**: Ciutat de les Arts, il Mercat Central, il letto del Túria trasformato in parco, il Cabanyal con le facciate a mattonelle, la Malva-rosa, l'Albufera.
6. **Le Falles.** A marzo ogni quartiere ha il suo monumento e la mascletà. È un layer stagionale che nessuna mappa al mondo ha. Vale da solo la pena del progetto.

### Fonti globali, identiche a SF

- **Aerei**: ADS-B (adsb.lol / ADSBexchange / OpenSky) su Manises.
- **Barche**: AIS (AISStream.io gratuito via WebSocket, o Spire a pagamento).
- **Nuvole e nebbia**: qui **non** NOAA GOES-West. Serve **Meteosat / EUMETSAT** (MSG o MTG): sull'Europa il rapid scan è ogni 5 minuti, più fresco del GOES usato da SF.
- **Meteo a terra**: AEMET OpenData (API key gratuita a richiesta).
- **Edifici**: **Catastro** spagnolo (servizi INSPIRE WFS, anno di costruzione e uso) + OSM per i nomi.
- **Strade e semafori per la simulazione**: OSM, incrociato con i sensi di marcia del comune, che sono più affidabili.

---

## Parte 3 — Il piano, in fasi

### Fase 0 — Due verifiche che decidono tutto (mezza giornata)

Prima di scrivere una riga, due cose. Se la prima va male, il progetto cambia impianto.

1. **La copertura 3D di Google su València.** Apri Google Earth, attiva il layer di copertura 3D e guarda i confini esatti sulla città. Poi chiedi una chiave *Map Tiles API* e renderizza a mano un paio di viste del centro, del Cabanyal e del porto. Domanda: la mesh è buona o è un budino? Il Cabanyal basso e il porto sono i punti a rischio.
   *Se la copertura è scarsa, o se scegli la strada licenziata (sotto)*: vedi la Fase 1-bis.
2. **I termini d'uso dei 3D Tiles — VERIFICATO, ed è un problema.** Ho letto le [Map Tiles API Policies](https://developers.google.com/maps/documentation/tile/policies) ufficiali. Citazioni testuali:

   - *"Don't create content based on Google Maps Content."* — con esempi espliciti: *"don't trace or digitize features from satellite imagery, build 3D or terrain models"*
   - *"You may not use Map Tiles API for any non-visualization use cases, such as:"* → **Image analysis**, **Machine interpretation**, **Object detection or identification**, **Geodata extraction or resale**, **Offline uses, including for any of the above**
   - *"Cache or store Google Maps Content only as expressly permitted under the Google Maps Platform Service Specific Terms."*
   - L'unica apertura riguarda le sovrapposizioni: *"You may overlay your own 3D objects on Photorealistic 3D Tiles as long as the 3D objects aren't extracted, traced, or otherwise derived by hand or machine from Photorealistic 3D Tiles."*
   - E dal [blog ufficiale](https://mapsplatform.google.com/resources/blog/commonly-asked-questions-about-our-recently-launched-photorealistic-3d-tiles/), sulle misure: *"programmatically reading and recording measurements (heights, distances, elevations, etc.) from our 3D imagery"* … *"is considered derivative and is prohibited."*

   La pipeline di Small SF tocca questi punti in cinque passaggi su cinque: salva i render su disco, li dà in pasto a un modello immagine, pubblica il derivato, e ne estrae mappe di profondità e di quota. Che smallsf.com lo faccia non rende la cosa permessa.

   La policy non prevede eccezioni e dice esplicitamente che il supporto tecnico non può concederne: *"Google technical support engineers can't provide legal advice or grant exceptions"*, e rimanda a **contact Sales** *"if your use case requires custom licensing"*.

   Non è un parere legale ed è una decisione tua. Ma esiste una strada pulita, gratuita e per certi versi migliore, qui sotto.

**Decisioni da prendere qui**: perimetro (vedi sotto), nome e dominio, budget massimo per i crediti immagine.

**Perimetro consigliato**: non tutta València. Parti dal **Mercat Central / Plaça de l'Ajuntament** e cresci in un pezzo connesso verso Ruzafa, Ciutat Vella, l'Eixample, poi il Túria, poi Ciutat de les Arts, poi il Cabanyal e il porto.

Stima dimensioni, con la stessa densità di SF (2.925 tile per 121 km², cioè un tile ogni ~200 m):
- centro storico + Eixample + Ruzafa ≈ 12 km² → **~290 tile**
- nucleo urbano denso ≈ 45 km² → **~1.100 tile**
- intero comune ≈ 134 km² → **~3.200 tile**

### Fase 1-bis — La base 3D licenziata (alternativa a Google)

Tutto quello che serve per ricostruire València in 3D esiste in **CC BY 4.0**, gratis, con uso commerciale permesso e derivati permessi. È il contrario esatto del vincolo di Google.

| Dato | Fonte | Licenza | Cosa dà |
|---|---|---|---|
| **Nuvola di punti LiDAR classificata** | PNOA-LiDAR 2ª cobertura, lotto **VAL (Valencia)**, Centro de Descargas del CNIG | CC BY 4.0 | geometria di edifici e terreno, 0,5–4 punti/m², precisione verticale 15–20 cm |
| **MDT02** (modello del terreno a 2 m) | stesso, derivato dal PNOA-LiDAR | CC BY 4.0 | la quota del terreno, pronta: è la height map, già fatta |
| **Ortofoto 2025 a 15 cm**, anche *ortofoto verdadera* | Institut Cartogràfic Valencià (ICV) | CC BY 4.0 | le texture, a risoluzione più fine di quanto serva |
| **Volumetrie, anno di costruzione, uso** | Catastro (servizi INSPIRE) | riuso libero | altezze degli edifici e i dati del pannello "clicca un edificio" |
| **Ortofoto comunale 2025** | geoportale dell'Ajuntament, `FotoAerea_2025` | CC BY 4.0 | controllo incrociato |

Come si monta: la nuvola LiDAR dà i volumi, il Catastro corregge le altezze degli edifici, l'ortofoto a 15 cm si drappeggia sopra come texture, e il MDT02 è la height map. Poi **la stessa identica pipeline già costruita**: la camera ortografica, i tre passaggi, la griglia, la verifica. Cambia solo da dove arriva la geometria.

**Cosa ci perdi:** le facciate. Il LiDAR vede dall'alto, quindi i tetti vengono bene e i muri male, mentre la mesh fotogrammetrica di Google ha le facciate. I render saranno più spogli.

**Perché conta meno di quanto sembri:** il render non è il prodotto, è il canovaccio per il modello illustratore. La pagina di Small SF descrive i propri render di Google come *"accurate but kind of ugly: melted trees, blobby cars, and buildings that sag"* — e il modello li ridisegna comunque. Un render LiDAR + ortofoto è più spoglio ma più pulito, e le sue quote sono di precisione topografica, mentre Google dichiara che le proprie *"are not considered 'survey-grade'"*.

**Cosa ci guadagni:** nessun vincolo di licenza, nessun costo per richiesta, derivati espressamente permessi, dati che non spariscono se Google cambia i termini. Serve solo l'attribuzione.

### Fase 1 — La pipeline di render (1–2 settimane)

Il fondamento. Qui si vince o si perde.

- Browser headless (Playwright) con CesiumJS o `3d-tiles-renderer` su three.js, che carica i 3D Tiles di Google.
- **Camera ortografica**, inclinazione 45°, azimut fisso. La scelta dell'azimut è definitiva: cambiarla dopo significa ridisegnare tutto. Per València, guardare la città **da sud-est verso nord-ovest** mette il mare in primo piano e il porto in vista; da sud-ovest si privilegia il centro. Decidi guardando qualche render.
- Griglia di tile con sovrapposizione, render a 2048 px.
- **Nello stesso passaggio, tre render per ogni tile**: colore, **depth** (distanza dalla camera) e **height** (quota del terreno). Servono dopo per occlusione e quote stradali. Farli dopo significa rifare tutto.
- Attenzione al bug che ha morso l'autore: **il browser rimpicciolisce silenziosamente le immagini oltre una certa dimensione**. Height map e depth map vanno renderizzate a pezzi piccoli e ricucite.

### Fase 2 — Il quartiere di prova (1 settimana)

20–40 tile sul centro storico. Serve a fissare tre cose, prima di spendere sul serio.

- **Lo stile.** Il primo tile è il seme di tutto: ogni tile successivo lo riceve come riferimento. Investi tempo qui. València non è San Francisco: mattonelle, azulejos, tetti a tegole, palme, facciate ocra e albero di arance. Il prompt deve dirlo.
- **Il modello.** Confronta su 10 tile identici: GPT Image 2 a qualità massima, un concorrente, e misura. L'autore di SF ha provato anche un **LoRA proprio** addestrato sui tile già fatti: da lontano gli piaceva più di GPT, da vicino perdeva i dettagli. Opzione da tenere per quando hai 300 tile di training.
- **Il costo reale per tile**, misurato, non stimato.

Ordine di grandezza da verificare col listino del giorno: a 0,20–0,50 $ per tile a qualità massima, con il 50–100% di ritentativi che l'esperienza di SF suggerisce, il nucleo denso (1.100 tile) sta fra **400 e 1.100 $**. Il solo centro storico fra **100 e 300 $**. Questo è il numero che decide quanto grande fare la mappa.

### Fase 3 — Cuciture e piramide (3–5 giorni)

- Taglio su **percorso di minimo disaccordo** nella sovrapposizione (seam carving / min-cut), sfumatura 14 px. Non cross-fade.
- **Regola ferrea appresa da SF**: i tile di sola acqua — e a València ce n'è molta, mare e Albufera — **non vanno mai al modello**. Mare dipinto a mano.
- `libvips dzsave` per la piramide Deep Zoom, poi su CDN (R2 o Bunny: a questi volumi costano meno dell'egress di Vercel).

### Fase 4 — Il viewer (1 settimana)

OpenSeadragon + overlay canvas, un modulo per layer, come SF. Non serve React: è un canvas a 60 fps, un framework qui è peso morto.
Il cuore è `geo.js`: le matrici che convertono lat/lon → ECEF → mondo → pixel di mappa. Va fatto bene una volta e non si tocca più.

### Fase 5 — I layer vivi, in quest'ordine

Ordinati per rapporto resa/fatica:

1. **Luce e sole** (1 giorno). Posizione reale del sole, dorato al tramonto, lampioni accesi dopo il buio. Massima resa per il minimo sforzo.
2. **Bus EMT live** (3–4 giorni). Layer 384 + ricostruzione dell'identità dei veicoli + interpolazione fra refresh. Il dato c'è ed è fresco.
3. **Semafori e traffico simulato** (2–3 settimane). La parte difficile e quella di cui l'autore di SF è più fiero. 1.072 semafori reali, 11.277 segmenti con senso di marcia, **e la densità pilotata dallo stato traffico reale ogni 3 minuti**. Qui superi l'originale.
4. **Occlusione dal depth** (1 settimana). Senza questa i veicoli galleggiano sopra i tetti e tutto sembra finto. Non è opzionale.
5. **Barche AIS nel porto** (3 giorni). Spettacolare, dato globale e facile.
6. **Aerei ADS-B** (2 giorni). Facile.
7. **Nuvole e nebbia Meteosat** (1 settimana). Più fresco del GOES di SF.
8. **Edifici cliccabili** (4 giorni). Catastro + OSM.
9. **Metro e tram FGV** (1 settimana). Su previsioni d'orario, non GPS.
10. **Valenbisi** (1 giorno). Stazioni che respirano.

### Fase 6 — Carattere (in parallelo, sempre)

La pagina "how it's made" di SF è metà del suo successo: 86.880 visite. Scrivila mentre costruisci, non dopo.
Easter egg, modalità tabellone partenze per un vecchio iPad, newsletter, e **le Falles**: il layer stagionale che rende questo progetto di València e non di una città generica.

---

## Parte 4 — Quale modello Claude usare

Prima una precisazione che conta: **Claude non disegna i tile.** Le illustrazioni le fa un modello immagine (GPT Image 2, Higgsfield, o un LoRA tuo). Claude è l'ingegnere: scrive la pipeline, la matematica della proiezione, la simulazione, il viewer. Nella pagina di Small SF l'autore scrive "I (Claude) render them" proprio in questo senso.

| Fase | Modello | Perché |
|---|---|---|
| Matematica della proiezione, depth e occlusione, simulazione traffico, algoritmo di cucitura | **Opus 5.5** | Sono i punti dove l'autore di SF ha perso settimane. Ragionamento geometrico, bug sottili che non danno errore ma rendono la mappa falsa. Qui il modello migliore si ripaga. |
| Pipeline di render, adapter per ogni feed, moduli JS dei layer, UI, orchestrazione dei lotti | **Sonnet 5.5** | Il 70% del lavoro. Volume di codice ben specificato, dove la velocità conta più della profondità. |
| Rinomina file, parsing di log, cicli di retry, bookkeeping dei tile, monitoraggio | **Haiku 5.5** | Lavoro meccanico e ripetitivo, a costo minimo. |

Modo di lavorare consigliato: **Opus per progettare, Sonnet per costruire.** Apri con Opus quando devi decidere un'architettura o sbrogliare un bug geometrico, passa a Sonnet per scrivere il grosso. Su una pipeline di migliaia di tile la differenza di costo fra i modelli si somma; la differenza di qualità si somma solo nei punti difficili.

---

## Parte 5 — Rischi, in ordine di gravità

1. **La copertura 3D di Google su València.** Rischio esistenziale per l'impianto. Verificare in Fase 0, non dopo.
2. **I termini d'uso dei 3D Tiles** per opere derivate pubblicate. Leggere prima di spendere.
3. **Il costo dei crediti immagine**, tutto di tasca propria. Si controlla col perimetro: parti piccolo, cresci se il progetto prende.
4. **L'azimut della camera e lo stile del primo tile** sono decisioni irreversibili. Costano una settimana adesso o tutto il lavoro dopo.
5. **Il feed EMT è un endpoint non documentato**, senza garanzia di continuità e senza ID veicolo. Costruiscilo con un fallback su GTFS statico.
6. **Attribuzione CC BY 4.0** per i dati comunali: obbligatoria, va in pagina.

---

## Il primo passo concreto

Fase 0, punto 1: aprire Google Earth sulla copertura 3D di València e renderizzare tre viste di prova (Mercat Central, Cabanyal, porto). Da lì si decide tutto il resto.
