/**
 * geoportal.mjs — scarica layer dal geoportale del comune di Valencia.
 *
 * E' un ArcGIS Server aperto, senza chiave e con CORS libero. Due cose da
 * sapere per usarlo bene:
 *   - restituisce al massimo 1000 elementi per richiesta: si pagina con
 *     resultOffset finche' una pagina torna corta;
 *   - le coordinate si chiedono in EPSG:25830 (UTM 30N, metri), che e' il loro
 *     sistema nativo: niente riproiezione lato server, niente arrotondamenti.
 *
 * Licenza dei dati: CC BY 4.0, attribuzione all'Ajuntament de València.
 */

const BASE = 'https://geoportal.valencia.es/server/rest/services';

/**
 * @param servizio  es. 'OPENDATA/UrbanismoEInfraestructuras/MapServer/223'
 * @param bbox      [xmin, ymin, xmax, ymax] in EPSG:25830, o null per tutto
 * @param campi     elenco dei campi da chiedere
 */
export async function scaricaLayer(servizio, { bbox = null, campi = ['*'], pagina = 1000, onPagina = () => {} } = {}) {
  const tutti = [];
  for (let offset = 0; offset < 200_000; offset += pagina) {
    const p = new URLSearchParams({
      where: '1=1',
      outFields: campi.join(','),
      returnGeometry: 'true',
      outSR: '25830',
      resultOffset: String(offset),
      resultRecordCount: String(pagina),
      f: 'json',
    });
    if (bbox) {
      p.set('geometry', bbox.join(','));
      p.set('geometryType', 'esriGeometryEnvelope');
      p.set('inSR', '25830');
      p.set('spatialRel', 'esriSpatialRelIntersects');
    }
    const r = await fetch(`${BASE}/${servizio}/query?${p}`, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`${servizio}: HTTP ${r.status}`);
    const j = await r.json();
    if (j.error) throw new Error(`${servizio}: ${j.error.message ?? JSON.stringify(j.error)}`);
    const f = j.features ?? [];
    tutti.push(...f);
    onPagina(offset, f.length);
    if (f.length < pagina && !j.exceededTransferLimit) break;
  }
  return tutti;
}
