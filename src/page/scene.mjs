/**
 * scene.mjs — la scena three.js che gira nel browser headless.
 *
 * Espone window.SMALL, che il driver Playwright pilota:
 *   init(opts)        prepara scena, renderer e sorgente dei 3D Tiles
 *   renderPass(spec)  posiziona la camera ortografica, aspetta il caricamento,
 *                     renderizza un passaggio e restituisce i pixel in PNG
 *
 * Tre passaggi, dalla stessa geometria:
 *   color   l immagine, cosi' come la vede la camera obliqua
 *   depth   dot(mondo, fwd) in centimetri: quanto e' lontano ogni pixel.
 *           Serve a far scomparire un autobus dietro l angolo di un edificio.
 *   height  la z del mondo in centimetri, vista dall alto. Serve a dare a ogni
 *           punto di strada la sua quota vera, altrimenti le auto del
 *           cavalcavia camminano sopra gli alberi.
 *
 * depth e height sono DATI, non immagini: niente antialiasing, niente
 * correzione colore, niente tone mapping. Un pixel interpolato fra due valori
 * codificati non e' una media, e' un numero sbagliato.
 */

import * as THREE from 'three';
import { TilesRenderer } from '3d-tiles-renderer';
import { GoogleCloudAuthPlugin, TileCompressionPlugin } from '3d-tiles-renderer/plugins';

const ENCODE_FRAG = /* glsl */`
  varying vec3 vWorld;
  uniform vec3 uAxis;
  uniform float uOffset;
  uniform float uScale;
  void main() {
    float v = (dot(vWorld, uAxis) + uOffset) * uScale;
    float q = clamp(floor(v + 0.5), 0.0, 16777215.0);
    float r = floor(q / 65536.0);
    float g = floor((q - r * 65536.0) / 256.0);
    float b = q - r * 65536.0 - g * 256.0;
    gl_FragColor = vec4(r / 255.0, g / 255.0, b / 255.0, 1.0);
  }
`;

const ENCODE_VERT = /* glsl */`
  varying vec3 vWorld;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const state = {
  renderer: null, scene: null, camera: null, tiles: null,
  encodeMaterial: null, opts: null, log: [],
};

function note(msg) {
  state.log.push(`${new Date().toISOString().slice(11, 19)} ${msg}`);
  if (state.log.length > 400) state.log.shift();
}

function makeRenderer(size) {
  const renderer = new THREE.WebGLRenderer({
    antialias: false,       // niente AA: per depth e height sarebbe corruzione
    alpha: false,
    preserveDrawingBuffer: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(1);
  renderer.setSize(size, size, true);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  document.body.appendChild(renderer.domElement);
  return renderer;
}

/** La matrice che porta da ECEF al frame locale della citta' (x=est, y=nord, z=su). */
function ecefToWorldMatrix(frame) {
  const { east, north, up } = frame.basis;
  const a = frame.anchorEcef;
  // righe = base ENU, piu' la traslazione che porta l ancora nell origine
  const R = new THREE.Matrix4().set(
    east[0],  east[1],  east[2],  0,
    north[0], north[1], north[2], 0,
    up[0],    up[1],    up[2],    0,
    0,        0,        0,        1,
  );
  const T = new THREE.Matrix4().makeTranslation(-a[0], -a[1], -a[2]);
  return R.multiply(T);
}

/** Scena finta, per provare tutta la catena senza chiave di Google. */
function buildSyntheticCity(scene) {
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(4000, 4000),
    new THREE.MeshStandardMaterial({ color: 0x8a8f7a }),
  );
  scene.add(ground); // il piano sta su z=0, cioe' il livello del mare locale

  const rng = (() => { let s = 12345; return () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296; })();
  const palette = [0xd9cdb7, 0xc9b79a, 0xe0d6c2, 0xb9a98c];
  // Una piazza garantita vuota: serve come sonda di terreno VISIBILE nei
  // controlli. Senza un punto scoperto noto, ogni sonda a terra rischia di
  // finire dietro un edificio e il controllo non dice nulla.
  const PLAZA = { x: -300, y: -300, r: 70 };
  for (let i = 0; i < 400; i++) {
    const w = 10 + rng() * 25, d = 10 + rng() * 25, h = 8 + rng() * 40;
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(w, d, h),
      new THREE.MeshStandardMaterial({ color: palette[(rng() * palette.length) | 0] }),
    );
    // griglia a blocchi, per avere strade riconoscibili
    const gx = Math.round((rng() - 0.5) * 20) * 90;
    const gy = Math.round((rng() - 0.5) * 20) * 90;
    const mx = gx + (rng() - 0.5) * 40, my = gy + (rng() - 0.5) * 40;
    if (Math.hypot(mx - PLAZA.x, my - PLAZA.y) < PLAZA.r) continue; // la piazza resta vuota
    m.position.set(mx, my, h / 2);
    scene.add(m);
  }
  // un riferimento alto e inconfondibile sull origine: il "Micalet" finto, 51 m
  const tower = new THREE.Mesh(
    new THREE.CylinderGeometry(7, 8, 51, 8),
    new THREE.MeshStandardMaterial({ color: 0xbf8f5a }),
  );
  tower.rotation.x = Math.PI / 2;   // i cilindri di three crescono in y, qui su e' z
  tower.position.set(0, 0, 25.5);
  scene.add(tower);
  note('scena sintetica: edifici su griglia 90 m, torre di 51 m sull origine, piazza vuota in (-300,-300) r=70');
}

const SMALL = {
  async init(opts) {
    state.opts = opts;
    const size = opts.renderPx;
    state.renderer = makeRenderer(size);
    state.scene = new THREE.Scene();
    state.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);

    // luce neutra: in questa fase serve la geometria, non l atmosfera.
    // La luce vera arrivera' nel layer atmosphere del viewer.
    state.scene.add(new THREE.AmbientLight(0xffffff, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(-0.4, -0.5, 1);
    state.scene.add(sun);

    state.encodeMaterial = new THREE.ShaderMaterial({
      vertexShader: ENCODE_VERT,
      fragmentShader: ENCODE_FRAG,
      uniforms: {
        uAxis: { value: new THREE.Vector3(0, 0, 1) },
        uOffset: { value: 0 },
        uScale: { value: 100 },
      },
    });

    if (opts.synthetic) {
      buildSyntheticCity(state.scene);
      return { mode: 'synthetic' };
    }

    const tiles = new TilesRenderer();
    tiles.registerPlugin(new GoogleCloudAuthPlugin({
      apiToken: opts.apiKey,
      autoRefreshToken: true,
      useRecommendedSettings: false,   // vogliamo noi il controllo sul livello di dettaglio
    }));
    tiles.registerPlugin(new TileCompressionPlugin());
    tiles.errorTarget = opts.errorTarget ?? 2;
    tiles.lruCache.maxSize = 1200;
    tiles.lruCache.minSize = 600;
    tiles.downloadQueue.maxJobs = 12;
    tiles.parseQueue.maxJobs = 4;

    // Qui avviene il cambio di coordinate: tutto il mondo three diventa il
    // frame locale della citta' in metri. Senza questo, lavoreremmo su numeri
    // da 6,4 milioni di metri e la precisione float della GPU sparirebbe.
    const m = ecefToWorldMatrix(opts.frame);
    m.decompose(tiles.group.position, tiles.group.quaternion, tiles.group.scale);

    tiles.setCamera(state.camera);
    tiles.setResolution(state.camera, size, size);
    state.scene.add(tiles.group);
    state.tiles = tiles;

    const errors = [];
    tiles.addEventListener('load-error', (e) => {
      errors.push(String(e?.error?.message ?? e?.error ?? 'errore sconosciuto'));
      if (errors.length > 20) errors.shift();
    });
    state.errors = errors;

    // Aspettare la RADICE del tileset prima di dichiararsi pronti.
    // Senza questa attesa il primo tile parte mentre la richiesta di radice e'
    // ancora in volo: loadProgress vale 1 perche' non c e' ancora NIENTE in
    // coda, settle() crede di aver finito, e il tile esce nero. Il bug si
    // manifesta solo sul primo tile di ogni sessione, che e' il modo peggiore
    // per accorgersene.
    const rootReady = await new Promise((resolve) => {
      if (tiles.rootTileSet) return resolve(true);
      const t0 = performance.now();
      const onSet = () => { cleanup(); resolve(true); };
      const timer = setInterval(() => {
        // update() e' cio' che INNESCA la richiesta di radice: senza chiamarlo
        // si aspetta per sempre un download che nessuno ha mai iniziato.
        tiles.update();
        if (tiles.rootTileSet) { cleanup(); resolve(true); }
        else if (performance.now() - t0 > 60000) { cleanup(); resolve(false); }
      }, 100);
      const cleanup = () => { clearInterval(timer); tiles.removeEventListener('load-tile-set', onSet); };
      tiles.addEventListener('load-tile-set', onSet);
    });
    if (!rootReady) throw new Error('la radice del tileset di Google non e arrivata entro 60s');

    note('TilesRenderer pronto, radice del tileset caricata');
    return { mode: 'google', rootReady };
  },

  /** Posiziona la camera ortografica secondo i parametri del tile. */
  setCamera(c) {
    const cam = state.camera;
    cam.left = -c.halfU; cam.right = c.halfU;
    cam.top = c.halfV;   cam.bottom = -c.halfV;
    cam.near = c.near;   cam.far = c.far;
    cam.up.set(c.up[0], c.up[1], c.up[2]);
    cam.position.set(c.eye[0], c.eye[1], c.eye[2]);
    cam.lookAt(c.target[0], c.target[1], c.target[2]);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    if (state.tiles) {
      state.tiles.setResolution(cam, c.renderPx, c.renderPx);
      state.tiles.update();
    }
  },

  /**
   * Aspetta che i tile per l inquadratura corrente siano caricati.
   * loadProgress arriva a 1 quando non ci sono piu' download in coda per
   * questa camera; chiediamo qualche frame stabile in piu' perche' un tile
   * appena arrivato puo' farne scattare altri.
   */
  async settle({ timeoutMs = 120000, stableFrames = 12 } = {}) {
    if (!state.tiles) return { progress: 1, stable: true, ms: 0, errors: [] };
    const t0 = performance.now();
    let stable = 0, maxVisible = 0;
    while (performance.now() - t0 < timeoutMs) {
      state.tiles.update();
      state.renderer.render(state.scene, state.camera);
      const p = state.tiles.loadProgress;
      const visible = state.tiles.visibleTiles?.size ?? 0;
      if (visible > maxVisible) maxVisible = visible;

      // Due condizioni, non una: la coda e' vuota E c e' qualcosa da vedere.
      // loadProgress === 1 da solo significa anche "non ho ancora iniziato".
      stable = (p >= 1 && visible > 0) ? stable + 1 : 0;
      if (stable >= stableFrames) {
        return { progress: p, visible, stable: true, ms: Math.round(performance.now() - t0),
                 errors: state.errors?.slice(-5) ?? [] };
      }
      await new Promise((r) => requestAnimationFrame(r));
    }
    return { progress: state.tiles.loadProgress, visible: state.tiles.visibleTiles?.size ?? 0,
             maxVisible, stable: false,
             ms: Math.round(performance.now() - t0), errors: state.errors?.slice(-5) ?? [] };
  },

  /**
   * Renderizza un passaggio e restituisce un PNG in base64.
   *
   * pass = 'color' | 'depth' | 'height'
   * Per depth e height applichiamo il materiale di codifica a TUTTA la scena
   * con scene.overrideMaterial: texture, luci e colori non contano, conta solo
   * la geometria.
   */
  async renderPass(pass, axis, offset, scale) {
    const { renderer, scene, camera } = state;
    if (pass === 'color') {
      scene.overrideMaterial = null;
    } else {
      const u = state.encodeMaterial.uniforms;
      u.uAxis.value.set(axis[0], axis[1], axis[2]);
      u.uOffset.value = offset;
      u.uScale.value = scale;
      scene.overrideMaterial = state.encodeMaterial;
    }
    if (state.tiles) state.tiles.update();
    renderer.render(scene, camera);
    scene.overrideMaterial = null;
    // PNG: senza perdite, e con alpha a 255 niente premoltiplicazione che
    // falsifichi i byte dei passaggi di dati.
    return renderer.domElement.toDataURL('image/png').split(',')[1];
  },

  logs() { return state.log.join('\n'); },

  /** Autodiagnosi: la catena di codifica restituisce i byte esatti? */
  async selfTest() {
    const { renderer } = state;
    const gl = renderer.getContext();
      const info = {
      webgl: gl.getParameter(gl.VERSION),
      renderer: (() => {
        const d = gl.getExtension('WEBGL_debug_renderer_info');
        return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'sconosciuto';
      })(),
      maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      canvas: [renderer.domElement.width, renderer.domElement.height],
    };

    // un piano a quota nota, renderizzato dall alto: ogni pixel deve tornare 12.34 m
    const probe = new THREE.Scene();
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(1000, 1000), state.encodeMaterial);
    plane.position.set(0, 0, 12.34);
    probe.add(plane);
    const cam = new THREE.OrthographicCamera(-100, 100, 100, -100, 1, 1000);
    cam.up.set(0, 1, 0);
    cam.position.set(0, 0, 500);
    cam.lookAt(0, 0, 0);
    cam.updateProjectionMatrix();
    const u = state.encodeMaterial.uniforms;
    u.uAxis.value.set(0, 0, 1); u.uOffset.value = 1000; u.uScale.value = 100;
    renderer.render(probe, cam);
    const px = new Uint8Array(4);
    gl.readPixels(Math.floor(info.canvas[0] / 2), Math.floor(info.canvas[1] / 2), 1, 1,
                  gl.RGBA, gl.UNSIGNED_BYTE, px);
    const decoded = ((px[0] << 16) | (px[1] << 8) | px[2]) / 100 - 1000;
    return { ...info, encodeProbe: { bytes: [...px].slice(0, 3), decoded, expected: 12.34,
             ok: Math.abs(decoded - 12.34) < 0.011 } };
  },
};

window.SMALL = SMALL;
window.__SMALL_READY__ = true;
