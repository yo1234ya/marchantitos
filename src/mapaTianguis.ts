import { Popup, setWorkerUrl, type Map as MapLibreMap, type MapMouseEvent, type LineLayerSpecification } from 'maplibre-gl';
import * as turf from '@turf/turf';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';

setWorkerUrl(workerUrl);

export type Coordenada = [number, number];
export type DatosTianguis = {
  id: string;
  nombre: string;
  dias: string[];
  apertura: string;
  cierre: string;
  vertices: Coordenada[];
};

export const PITCH_INICIAL = 60;
export const ZOOM_MANCHA = 14;
export const ZOOM_PUESTOS = 17;
export const ANCHO_VISUAL_INICIAL = 1.75;

const ANCHOS_Z17: Record<string, number> = {
  road_minor: 9,
  road_minor_casing: 11,
  road_secondary_tertiary: 12,
  road_secondary_tertiary_casing: 14,
  road_trunk_primary: 17,
  road_trunk_primary_casing: 19,
  road_motorway: 23,
  road_motorway_casing: 25,
  road_motorway_link: 12,
  road_motorway_link_casing: 14,
  road_link: 10
};

export function crearAjusteCalles(mapa: MapLibreMap) {
  type AnchoLinea = NonNullable<LineLayerSpecification['paint']>['line-width'];
  const capas = Object.entries(ANCHOS_Z17).flatMap(([id, base]) => {
    if (mapa.getLayer(id)?.type !== 'line') return [];
    const original: AnchoLinea = mapa.getPaintProperty(id, 'line-width');
    return original === undefined ? [] : [{ id, base, original }];
  });

  let aplicado: number | null | undefined;
  return (ancho: number | null) => {
    if (ancho === aplicado) return;
    aplicado = ancho;
    for (const { id, base, original } of capas) {
      mapa.setPaintProperty(id, 'line-width', ancho === null ? original : [
        'interpolate', ['exponential', 2], ['zoom'],
        14, base * ancho / 8,
        17, base * ancho,
        20, base * ancho * 8,
        22, base * ancho * 32
      ]);
    }
  };
}

export function nivelMapa(zoom: number) {
  if (zoom < ZOOM_MANCHA) return 'pins';
  if (zoom < ZOOM_PUESTOS) return 'manchas';
  return 'puestos';
}

export function horarioCompletoValido(apertura?:string,cierre?:string):boolean {
  return !!apertura&&!!cierre&&/^([01]\d|2[0-3]):[0-5]\d$/.test(apertura)&&/^([01]\d|2[0-3]):[0-5]\d$/.test(cierre)&&apertura<cierre;
}

const relojGuadalajara = new Intl.DateTimeFormat('es-MX', {
  timeZone: 'America/Mexico_City',
  weekday: 'long',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

export function horarioLocalTianguis(t: DatosTianguis, fecha = new Date()) {
  const partes = relojGuadalajara.formatToParts(fecha);
  const valor = (tipo: Intl.DateTimeFormatPartTypes) => partes.find(p => p.type === tipo)?.value ?? '';
  const normalizarDia = (d: string) => d.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  const dia = normalizarDia(valor('weekday'));
  return {
    hora: `${valor('hour')}:${valor('minute')}`,
    operaHoy: t.dias.some(d => normalizarDia(d) === dia)
  };
}


export function tianguisAbierto(t: DatosTianguis, fecha = new Date()) {
  const { hora, operaHoy } = horarioLocalTianguis(t, fecha);
  return operaHoy && horarioCompletoValido(t.apertura, t.cierre) && hora >= t.apertura && hora < t.cierre;
}

type InteraccionTianguis = {
  mercados: ReadonlyMap<string, DatosTianguis>;
  capasMancha: string[];
  capasPuestos: string[];
  permiteFicha: () => boolean;
  entrarMancha: (id: string) => void;
  entrarPuestos: (id: string) => void;
};

export function vincularInteraccionTianguis(mapa: MapLibreMap, {
  mercados, capasMancha, capasPuestos, permiteFicha, entrarMancha, entrarPuestos
}: InteraccionTianguis) {
  const toleranciaToque = 10;
  const contenedor = mapa.getContainer();
  const canvas = mapa.getCanvas();
  const idFicha = 'ficha-mapa-tianguis';
  let ficha: { popup: Popup; id: string; pin?: HTMLElement; reloj: number } | null = null;
  let inicio: Coordenada | null = null;
  let primerToque: { id: string; punto: Coordenada; instante: number } | null = null;

  function cerrar() {
    if (!ficha) return;
    window.clearInterval(ficha.reloj);
    ficha.pin?.removeAttribute('aria-describedby');
    ficha.popup.remove();
    ficha = null;
  }

  function mostrar(t: DatosTianguis, ancla: Coordenada, pin?: HTMLElement) {
    if (ficha?.id === t.id) return;
    cerrar();
    const contenido = document.createElement('div');
    contenido.id = idFicha;
    contenido.className = 'ficha-mapa-tianguis';
    contenido.setAttribute('role', 'tooltip');

    const nombre = document.createElement('strong');
    nombre.textContent = t.nombre;
    const dias = document.createElement('span');
    dias.textContent = t.dias.length ? t.dias.join(', ') : 'Días por definir';
    const horario = document.createElement('span');
    const horarioValido = horarioCompletoValido(t.apertura, t.cierre);
    horario.textContent = horarioValido ? `${t.apertura}–${t.cierre}` : 'Horario por definir';
    const estado = document.createElement('span');

    function actualizarEstado() {
      const abierto = tianguisAbierto(t);
      const texto = abierto ? 'Abierto' : 'Cerrado';
      if (estado.textContent === texto) return;
      estado.textContent = texto;
      estado.className = `mini-estado ${abierto ? 'abierto' : 'cerrado'}`;
    }

    contenido.append(nombre, dias, horario, estado);
    actualizarEstado();
    const popup = new Popup({
      closeButton: false, closeOnClick: false, offset: pin ? 20 : 12,
      maxWidth: '246px', className: 'popup-tianguis'
    }).setLngLat(ancla).setDOMContent(contenido).addTo(mapa);
    pin?.setAttribute('aria-describedby', idFicha);
    ficha = { popup, id: t.id, pin, reloj: window.setInterval(actualizarEstado, 5000) };
  }

  function buscarPin(elemento: EventTarget | null) {
    return elemento instanceof Element ? elemento.closest<HTMLElement>('.pin-tianguis') : null;
  }

  function coordenadaCanvas(x: number, y: number): Coordenada {
    const rect = canvas.getBoundingClientRect();
    return [x - rect.left, y - rect.top];
  }

  function mercadoEn(punto: Coordenada) {
    if (!permiteFicha() || mapa.isMoving()) return undefined;
    if (nivelMapa(mapa.getZoom()) === 'puestos' && mapa.queryRenderedFeatures(punto, { layers: capasPuestos }).length) return undefined;
    const id = mapa.queryRenderedFeatures(punto, { layers: capasMancha })[0]?.properties?.tianguisId;
    return typeof id === 'string' ? mercados.get(id) : undefined;
  }

  function mostrarEn(punto: Coordenada, destino: EventTarget | null) {
    if (!permiteFicha() || mapa.isMoving()) {
      cerrar();
      return undefined;
    }
    const pin = buscarPin(destino);
    if (pin) {
      const t = mercados.get(pin.dataset.tianguisId ?? '');
      const p = t && turf.pointOnFeature(turf.polygon([[...t.vertices, t.vertices[0]]])).geometry.coordinates;
      if (t && p) mostrar(t, [p[0], p[1]], pin);
      return t;
    }
    const t = destino === canvas ? mercadoEn(punto) : undefined;
    if (t) {
      const posicion = mapa.unproject(punto);
      mostrar(t, [posicion.lng, posicion.lat]);
    } else {
      cerrar();
    }
    return t;
  }

  function moverCursor(e: PointerEvent) {
    if (e.pointerType === 'touch') return;
    if (e.buttons) cerrar();
    else mostrarEn(coordenadaCanvas(e.clientX, e.clientY), e.target);
  }

  function enfocarPin(e: FocusEvent) {
    if (buscarPin(e.target)?.matches(':focus-visible')) mostrarEn([0, 0], e.target);
  }

  function dobleClic(e: MapMouseEvent) {
    if (nivelMapa(mapa.getZoom()) !== 'manchas' || e.originalEvent.target !== canvas) return;
    const t = mercadoEn([e.point.x, e.point.y]);
    if (t) entrarPuestos(t.id);
  }

  function iniciarToque(e: TouchEvent) {
    if (e.touches.length !== 1) {
      cancelarToque();
      return;
    }
    inicio = [e.touches[0].clientX, e.touches[0].clientY];
  }

  function cancelarToque() {
    inicio = null;
    primerToque = null;
  }

  function esToqueCorto(toque: Touch | undefined) {
    return !!inicio && !!toque &&
      Math.hypot(toque.clientX - inicio[0], toque.clientY - inicio[1]) <= toleranciaToque;
  }

  function moverToque(e: TouchEvent) {
    if (e.touches.length !== 1 || !esToqueCorto(e.touches[0])) cancelarToque();
  }

  function terminarToque(e: TouchEvent) {
    const toque = e.changedTouches[0];
    if (e.touches.length || !esToqueCorto(toque)) {
      cancelarToque();
      return;
    }
    inicio = null;
    const punto = coordenadaCanvas(toque.clientX, toque.clientY);
    const t = mostrarEn(punto, e.target);
    if (!t) {
      primerToque = null;
      return;
    }

    // Evita que el navegador convierta el primer toque sobre el pin en un clic de acercamiento.
    if (e.cancelable) e.preventDefault();
    const instante = performance.now();
    if (primerToque?.id === t.id && instante - primerToque.instante <= 350 &&
        Math.hypot(punto[0] - primerToque.punto[0], punto[1] - primerToque.punto[1]) <= 28) {
      primerToque = null;
      const nivel = nivelMapa(mapa.getZoom());
      if (nivel === 'pins') entrarMancha(t.id);
      if (nivel === 'manchas') entrarPuestos(t.id);
      return;
    }
    primerToque = { id: t.id, punto, instante };
  }

  function pulsarPuntero(e: PointerEvent) {
    if (e.pointerType !== 'touch') cerrar();
  }

  function tecla(e: KeyboardEvent) {
    if (e.key === 'Escape') cerrar();
  }

  mapa.on('dblclick', dobleClic);
  mapa.on('movestart', cerrar);
  mapa.on('contextmenu', cerrar);
  mapa.on('zoomstart', cancelarToque);
  contenedor.addEventListener('pointermove', moverCursor);
  contenedor.addEventListener('pointerleave', cerrar);
  contenedor.addEventListener('pointerdown', pulsarPuntero);
  contenedor.addEventListener('focusin', enfocarPin);
  contenedor.addEventListener('focusout', cerrar);
  contenedor.addEventListener('touchstart', iniciarToque, { passive: true });
  contenedor.addEventListener('touchmove', moverToque, { passive: true });
  contenedor.addEventListener('touchend', terminarToque, { passive: false });
  contenedor.addEventListener('touchcancel', cancelarToque);
  document.addEventListener('keydown', tecla);
  return () => {
    cerrar();
    mapa.off('dblclick', dobleClic);
    mapa.off('movestart', cerrar);
    mapa.off('contextmenu', cerrar);
    mapa.off('zoomstart', cancelarToque);
    contenedor.removeEventListener('pointermove', moverCursor);
    contenedor.removeEventListener('pointerleave', cerrar);
    contenedor.removeEventListener('pointerdown', pulsarPuntero);
    contenedor.removeEventListener('focusin', enfocarPin);
    contenedor.removeEventListener('focusout', cerrar);
    contenedor.removeEventListener('touchstart', iniciarToque);
    contenedor.removeEventListener('touchmove', moverToque);
    contenedor.removeEventListener('touchend', terminarToque);
    contenedor.removeEventListener('touchcancel', cancelarToque);
    document.removeEventListener('keydown', tecla);
  };
}

export const estilosMapaTianguis = `
          .popup-tianguis,
          .popup-tianguis .maplibregl-popup-content { pointer-events: none; }
          .ficha-mapa-tianguis {
            display: grid;
            gap: 3px;
            font: 12px/1.4 var(--editor-font), system-ui, sans-serif;
            color: #26332F;
            overflow-wrap: anywhere;
          }
          .ficha-mapa-tianguis strong { font-size: 13px; }
          .ficha-mapa-tianguis .mini-estado { margin-top: 3px; font-weight: 650; }
          .map-container .pin-tianguis {
            --pin-color: #52677B;
            width: 34px;
            height: 34px;
            padding: 0;
            border: 0;
            border-radius: 50%;
            background: transparent;
            cursor: pointer;
          }
          .map-container .pin-tianguis-activo { --pin-color: #16876B; }
          .pin-tianguis::before, .pin-tianguis::after {
            content: '';
            position: absolute;
            pointer-events: none;
          }
          .pin-tianguis::before {
            inset: 5px;
            border: 2px solid var(--pin-color);
            border-radius: 50%;
            animation: onda-tianguis 2.3s ease-out infinite;
          }
          .pin-tianguis::after {
            width: 18px;
            height: 18px;
            top: 5px;
            left: 6px;
            border: 2px solid white;
            border-radius: 50% 50% 50% 0;
            background: var(--pin-color);
            transform: rotate(-45deg);
            box-shadow: 0 1px 4px #172B3D55;
          }
          .pin-tianguis:focus-visible { outline: 2px solid #1F4C71; outline-offset: 2px; }
          @keyframes onda-tianguis {
            0% { transform: scale(0.85); opacity: 0.65; }
            85%, 100% { transform: scale(2.2); opacity: 0; }
          }
          @media (prefers-reduced-motion: reduce) {
            .pin-tianguis::before { animation: none; opacity: 0.45; }
          }
        `;
