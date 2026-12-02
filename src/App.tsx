import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  Popup,
  setWorkerUrl,
  type GeoJSONSource
} from 'maplibre-gl';
import * as turf from '@turf/turf';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import './App.css';

setWorkerUrl(workerUrl);

type Coordenada = [number, number];
type Linea = [Coordenada, Coordenada];
type Guias = { a: Linea; b: Linea };
type Tramo = { inicio: Coordenada; fin: Coordenada };
type TipoCalle = 'local' | 'secundaria' | 'principal';
type ModoDibujo = 'ninguno' | 'perimetro' | 'cuadra' | 'irregular' | 'editar-perimetro' | 'eje' | 'editar-eje';
type EstadoTianguis = 'borrador' | 'publicado';
type ModoCentral = 'doble' | 'sencilla' | 'ninguna';

type CarrilBase =
    | 'Perimetral A'
    | 'Central A'
    | 'Central B'
    | 'Central sencilla'
    | 'Perimetral B';

type Carril = CarrilBase | 'Central fusionado' | 'Irregular';

type Parte = {
  id: string;
  carril: CarrilBase;
  desde: number;
  hasta: number;
};

type Puesto = {
  id: string;
  carril: Carril;
  desde: number;
  hasta: number;
  partes?: Parte[];
  // Los puestos irregulares no dependen de las guías ni de los carriles.
  vertices?: Coordenada[];
  categoriaId?: string; // Referencia opcional al catálogo global.
  comercianteId?: string;
  nombreComercial?: string;
  descripcionComercial?: string;
  aperturaParticular?: string;
  cierreParticular?: string;
  aceptaTarjeta?: boolean;
  contactoComercial?: string;
  activo?: boolean; // Ausente en datos antiguos: activo por defecto.
};

type EjeComercial = { id: string; codigo: string; nombre: string; vertices: Coordenada[] };
const EJE_INICIAL = 'eje-a';
function ejeInicial(): EjeComercial {
  return { id: EJE_INICIAL, codigo: 'A', nombre: '', vertices: [] };
}

type Cuadra = {
  id: string;
  ejeId?: string;
  calle?: string;
  entreInicio?: string;
  entreFin?: string;
  tramo: Tramo;
  tipoCalle: TipoCalle;
  recorte: number;
  anchoPerimetral: number;
  anchoCentral: number;
  // Estaciones longitudinales en metros sobre el tramo original; independientes de las banquetas.
  limitesCentrales?: [number, number];
  guiasManuales: Guias | null;
  modoCentral: ModoCentral;
  carrilesDesactivados: CarrilBase[];
  puestos: Puesto[];
};

type Tianguis = {
  id: string;
  nombre: string;
  descripcion: string;
  estado: EstadoTianguis;
  ejes?: EjeComercial[];
  dias: string[];
  apertura: string;
  cierre: string;
  vertices: Coordenada[];
};

// Cada distribución pertenece exclusivamente a un tianguis. El editor
// trabaja con una sola distribución activa; las demás son de referencia.
type Distribucion = {
  tianguis: Tianguis | null;
  cuadras: Cuadra[];
  anchoVisual?: number;
};
type DistribucionTianguis = Distribucion & { tianguis: Tianguis };
type Proyecto = Distribucion & { otrosTianguis?: DistribucionTianguis[] };
type FiltroDia = 'todos' | 'Lunes' | 'Martes' | 'Miércoles' | 'Jueves' | 'Viernes' | 'Sábado' | 'Domingo';

function distribuciones(p: Proyecto): DistribucionTianguis[] {
  const activa = p.tianguis ? [{ tianguis: p.tianguis, cuadras: p.cuadras, anchoVisual: p.anchoVisual }] : [];
  return [...activa, ...(p.otrosTianguis ?? [])];
}

function activarDistribucion(p: Proyecto, id: string | null): Proyecto {
  const todas = distribuciones(p);
  const activa = todas.find(d => d.tianguis.id === id);
  return {
    tianguis: activa?.tianguis ?? null,
    cuadras: activa?.cuadras ?? [],
    anchoVisual: activa?.anchoVisual ?? 1.75,
    otrosTianguis: todas.filter(d => d.tianguis.id !== activa?.tianguis.id)
  };
}

function actualizarEstadoTianguis(p: Proyecto, id: string, estado: EstadoTianguis): Proyecto {
  if (p.tianguis?.id === id) return { ...p, tianguis: { ...p.tianguis, estado } };
  return { ...p, otrosTianguis: (p.otrosTianguis ?? []).map(d => d.tianguis.id === id
      ? { ...d, tianguis: { ...d.tianguis, estado } } : d) };
}

function coincideDia(t: Tianguis, dia: FiltroDia) {
  return dia === 'todos' || t.dias.includes(dia);
}

function incorporarDistribucion(p: Proyecto, t: Tianguis): Proyecto {
  return { tianguis: t, cuadras: p.tianguis ? [] : p.cuadras,
    anchoVisual: p.tianguis || !p.cuadras.length ? 1.75 : p.anchoVisual,
    otrosTianguis: distribuciones(p) };
}

function quitarDistribucion(p: Proyecto, dia: FiltroDia, id: string): Proyecto {
  if (p.tianguis?.id !== id) {
    return { ...p, otrosTianguis: (p.otrosTianguis ?? []).filter(d => d.tianguis.id !== id) };
  }
  const restantes = p.otrosTianguis ?? [];
  return activarDistribucion({ tianguis: null, cuadras: [], otrosTianguis: restantes },
      restantes.find(d => coincideDia(d.tianguis, dia))?.tianguis.id ?? null);
}

type Arrastre = {
  cuadraId: string;
  anteriorId: string;
  siguienteId: string;
  carril: CarrilBase;
};

type ArrastreIrregular = {
  cuadraId: string;
  puestoId: string;
  origen: Coordenada;
  pantalla: { x: number; y: number };
  originales: Coordenada[];
  destino: Coordenada[] | null;
  entrada: 'mouse' | 'touch';
  panActivo: boolean;
};

type MenuContextual = {
  x: number;
  y: number;
  cuadraId: string;
  puestoId: string | null;
  carriles: CarrilBase[];
  vertice?: number;
  insercion?: { lado: number; punto: Coordenada };
  tianguisIds?: string[];
  perimetro?: true;
  ejeId?: string;
  verticeEje?: true;
};

const ALMACEN_ANTERIOR = 'marchantitos-editor-v2';
const ALMACEN_V3 = 'marchantitos-editor-v3';
const ALMACEN_V4 = 'marchantitos-editor-v4';
const ALMACEN = 'marchantitos-editor-v5';
const ANCHO_PERIMETRAL_INICIAL = 2.3;
const COLOR_SIN_CATEGORIA = '#b4bcc5';
type ModoColorPuestos = 'categorias' | 'carriles';
type ModuloAdmin = 'mapa' | 'categorias' | 'comerciantes';
const MAX_HISTORIAL = 50;
const TIEMPO_PULSACION = 600;
const TOL_PULSACION = 10;
const UMBRAL_ARRASTRE_IRREGULAR = 6;
const TOL_BORDE_PX = 9;
const MIN_DISTANCIA_VERTICE_PX = 5;
const TOL = 0.00001;

const DIAS = [
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
  'Domingo'
] as const;

const COLORES: Record<Carril, string> = {
  'Perimetral A': '#55B894',
  'Central A': '#628FCF',
  'Central B': '#957CC6',
  'Central sencilla': '#658DBB',
  'Central fusionado': '#397EAF',
  'Irregular': '#CF7298',
  'Perimetral B': '#E5AE62'
};

const TIPOS: Record<
    TipoCalle,
    { nombre: string; base: number }
> = {
  local: {
    nombre: 'Local',
    base: 9
  },
  secundaria: {
    nombre: 'Secundaria',
    base: 12
  },
  principal: {
    nombre: 'Avenida principal',
    base: 17
  }
};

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

// --------------------------------------------------
// ALMACENAMIENTO LOCAL
// --------------------------------------------------

// Los UUID son identidad; las referencias espaciales son valores derivados.
function nuevoUUID(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // getRandomValues también está disponible al probar por HTTP en la red local.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function migrarIdentidadesPuestos(d: Distribucion): Distribucion {
  return { ...d, cuadras: d.cuadras.map(c => {
    // Las piezas de una fusión retienen identidad propia para recuperarlas al separar.
    // La tabla local evita cambiar dos veces un mismo ID heredado dentro de la cuadra.
    const ids = new Map<string, string>();
    const identidad = (id: string) => {
      if (ES_UUID.test(id)) return id;
      let uuid = ids.get(id);
      if (!uuid) { uuid = nuevoUUID(); ids.set(id, uuid); }
      return uuid;
    };
    return { ...c, puestos: c.puestos.map(p => ({ ...p, id: identidad(p.id),
      ...(p.partes ? { partes: p.partes.map(q => ({ ...q, id: identidad(q.id) })) } : {}) })) };
  }) };
}

function normalizarDistribucion(dato: Distribucion): Distribucion {
  if (!dato || !Array.isArray(dato.cuadras)) throw new Error('Formato inválido');
  const ejes = dato.tianguis?.ejes?.length ? dato.tianguis.ejes : [ejeInicial()];
  return {
      tianguis: dato.tianguis ? { ...dato.tianguis, estado: dato.tianguis.estado === 'publicado' ? 'publicado' : 'borrador', ejes } : null,
      anchoVisual: typeof dato.anchoVisual === 'number' && Number.isFinite(dato.anchoVisual)
          ? Math.max(1, Math.min(3, dato.anchoVisual)) : 1.75,

      cuadras: dato.cuadras.map(c => ({
        ...c,
        ejeId: ejes.some(e => e.id === c.ejeId) ? c.ejeId : ejes[0].id,

        modoCentral:
            c.modoCentral === 'sencilla' || c.modoCentral === 'ninguna'
                ? c.modoCentral
                : 'doble',

        // Mantiene la geometría de proyectos anteriores sin mostrar el control.
        recorte: Number.isFinite(c.recorte) ? c.recorte : 0,

        guiasManuales: c.guiasManuales ?? null,
        limitesCentrales: Array.isArray(c.limitesCentrales) && c.limitesCentrales.length === 2 &&
            c.limitesCentrales.every(Number.isFinite) && c.limitesCentrales[1] - c.limitesCentrales[0] >= 0.5
            ? c.limitesCentrales : undefined,

        // Los proyectos guardados anteriormente conservan todos sus carriles.
        carrilesDesactivados: Array.isArray(c.carrilesDesactivados)
            ? c.carrilesDesactivados.filter(x => carrilesConfigurados(c).includes(x))
            : [],

        puestos: Array.isArray(c.puestos)
            ? c.puestos.map(p => {
              // Compatibilidad con fusiones de
              // la versión anterior.
              if (
                  p.carril === 'Central fusionado' &&
                  !p.partes
              ) {
                return {
                  ...p,
                  partes: [
                    {
                      id: `${p.id}-A`,
                      carril: 'Central A' as CarrilBase,
                      desde: p.desde,
                      hasta: p.hasta
                    },
                    {
                      id: `${p.id}-B`,
                      carril: 'Central B' as CarrilBase,
                      desde: p.desde,
                      hasta: p.hasta
                    }
                  ]
                };
              }

              return p;
            })
            : []
      }))
    };

}

// Migración única, sin desplazar guías ni alterar el tramo central.
function ampliarPerimetrales(d: Distribucion): Distribucion {
  const ampliada = { ...d, cuadras: d.cuadras.map(c => ({ ...c,
    anchoPerimetral: Math.round(c.anchoPerimetral * 1.15 * 1000) / 1000 })) };
  const conflicto = conflictoIrregular(ampliada, d.anchoVisual ?? 1.75);
  if (conflicto) {
    console.warn('Se conservó el ancho anterior de', d.tianguis?.nombre, conflicto);
    return d;
  }
  return ampliada;
}

function cargarProyecto(): Proyecto {
  try {
    // No se elimina el almacenamiento v2 ni v3: quedan como respaldo de migración.
    const actual = localStorage.getItem(ALMACEN);
    const raw = actual ?? localStorage.getItem(ALMACEN_V4) ?? localStorage.getItem(ALMACEN_V3) ?? localStorage.getItem(ALMACEN_ANTERIOR);
    if (!raw) return { tianguis: null, cuadras: [], otrosTianguis: [] };
    const dato = JSON.parse(raw) as Proyecto;
    const preparar = (d: Distribucion) => {
      const normalizada = migrarIdentidadesPuestos(normalizarDistribucion(d));
      return actual === null ? ampliarPerimetrales(normalizada) : normalizada;
    };
    const activa = preparar(dato);
    const otros = (Array.isArray(dato.otrosTianguis) ? dato.otrosTianguis : []).map(preparar)
        .filter((d): d is DistribucionTianguis => d.tianguis !== null);
    return { ...activa, otrosTianguis: otros };

  } catch (e) {
    console.warn('No se pudo cargar el proyecto:', e);

    return {
      tianguis: null,
      cuadras: []
    };
  }
}

// --------------------------------------------------
// UTILIDADES GEOMÉTRICAS
// --------------------------------------------------

function coord(v: number[]): Coordenada {
  return [v[0], v[1]];
}

function interpolar(
    l: Linea,
    f: number
): Coordenada {
  const linea = turf.lineString(l);

  const largo = turf.length(
      linea,
      { units: 'meters' }
  );

  return coord(
      turf.along(
          linea,
          largo * Math.max(0, Math.min(1, f)),
          { units: 'meters' }
      ).geometry.coordinates
  );
}

function mover(
    p: Coordenada,
    rumbo: number,
    metros: number
): Coordenada {
  if (Math.abs(metros) < 1e-8) {
    return p;
  }

  return coord(
      turf.destination(
          turf.point(p),
          Math.abs(metros),
          rumbo + (metros >= 0 ? 90 : -90),
          { units: 'meters' }
      ).geometry.coordinates
  );
}

function poligono(vertices: Coordenada[]) {
  return turf.polygon([
    [...vertices, vertices[0]]
  ]);
}

function puntoMedio(l: Linea) {
  return lerp(l[0], l[1], 0.5);
}

// --------------------------------------------------
// GUÍAS AUTOMÁTICAS
// --------------------------------------------------

function obtenerGuias(
    c: Cuadra,
    anchoVisual: number
): Guias {
  if (c.guiasManuales) {
    return c.guiasManuales;
  }

  const linea: Linea = [
    c.tramo.inicio,
    c.tramo.fin
  ];

  const a = interpolar(
      linea,
      c.recorte / 100
  );

  const b = interpolar(
      linea,
      1 - c.recorte / 100
  );

  const rumbo = turf.bearing(
      turf.point(a),
      turf.point(b)
  );

  const lat = (a[1] + b[1]) / 2;

  const metrosPixel =
      156543.03392804097 *
      Math.cos(lat * Math.PI / 180) /
      2 ** 17;

  const mitad =
      TIPOS[c.tipoCalle].base *
      anchoVisual *
      metrosPixel /
      2;

  return {
    a: [
      mover(a, rumbo, -mitad),
      mover(b, rumbo, -mitad)
    ],

    b: [
      mover(a, rumbo, mitad),
      mover(b, rumbo, mitad)
    ]
  };
}

// --------------------------------------------------
// DISTRIBUCIÓN DE CARRILES
// --------------------------------------------------

// Marco métrico local para una cuadra: X sigue el tramo original y Y
// apunta a su derecha. A escala de una cuadra la aproximación es suficiente.
function marcoCuadra(c: Cuadra) {
  const origen = c.tramo.inicio;
  const my = 111195;
  const mx = my * Math.cos(origen[1] * Math.PI / 180);
  const este = (c.tramo.fin[0] - origen[0]) * mx;
  const norte = (c.tramo.fin[1] - origen[1]) * my;
  const largo = Math.hypot(este, norte);
  const ux = largo > 0 ? este / largo : 1;
  const uy = largo > 0 ? norte / largo : 0;
  return {
    largo,
    local(p: Coordenada): Coordenada {
      const e = (p[0] - origen[0]) * mx;
      const n = (p[1] - origen[1]) * my;
      return [e * ux + n * uy, e * uy - n * ux];
    },
    global(p: Coordenada): Coordenada {
      return [origen[0] + (p[0] * ux + p[1] * uy) / mx,
        origen[1] + (p[0] * uy - p[1] * ux) / my];
    }
  };
}

function limitesCentrales(c: Cuadra, largo = marcoCuadra(c).largo): [number, number] {
  return c.limitesCentrales ?? [largo * c.recorte / 100, largo * (1 - c.recorte / 100)];
}

type CarrilGeometrico = Exclude<Carril, 'Irregular'>;
type ExtremosCarril = { inicio: Linea; fin: Linea };

function lerp(a: Coordenada, b: Coordenada, f: number): Coordenada {
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

// Cada perimetral usa exclusivamente SU guía y su normal. Los centrales
// mantienen estaciones longitudinales propias, inicialmente las del tramo original; las guías
// se prolongan matemáticamente para calcular el centro, aunque una sea corta.
function geometriaCarriles(c: Cuadra, g: Guias): Record<CarrilGeometrico, ExtremosCarril> {
  const m = marcoCuadra(c);
  const a: Linea = [m.local(g.a[0]), m.local(g.a[1])];
  const b: Linea = [m.local(g.b[0]), m.local(g.b[1])];
  const [x0, x1] = limitesCentrales(c, m.largo);
  const convertir = (l: Linea): Linea => [m.global(l[0]), m.global(l[1])];
  const perimetral = (l: Linea, lado: -1 | 1): ExtremosCarril => {
    const dx = l[1][0] - l[0][0], dy = l[1][1] - l[0][1];
    const longitud = Math.hypot(dx, dy);
    const nx = longitud > 1e-6 ? -dy / longitud : 0;
    const ny = longitud > 1e-6 ? dx / longitud : 1;
    const seccionLocal = (p: Coordenada): Linea => {
      const exterior: Coordenada = [p[0] + lado * c.anchoPerimetral * nx,
        p[1] + lado * c.anchoPerimetral * ny];
      return convertir(lado === -1 ? [exterior, p] : [p, exterior]);
    };
    return { inicio: seccionLocal(l[0]), fin: seccionLocal(l[1]) };
  };
  const yEn = (l: Linea, x: number) => {
    const dx = l[1][0] - l[0][0];
    return Math.abs(dx) < 0.01 ? (l[0][1] + l[1][1]) / 2
        : l[0][1] + (x - l[0][0]) * (l[1][1] - l[0][1]) / dx;
  };
  const centroEn = (x: number) => (yEn(a, x) + yEn(b, x)) / 2;
  // Un ancho constante evita quiebres y mantiene las divisiones compartidas.
  const semi = Math.min(c.anchoCentral, Math.max(0.01,
      Math.min(yEn(b, x0) - yEn(a, x0), yEn(b, x1) - yEn(a, x1)) * 0.35));
  const central = (izq: number, der: number): ExtremosCarril => {
    const corte = (x: number): Linea => convertir([
      [x, centroEn(x) + izq * semi], [x, centroEn(x) + der * semi]
    ]);
    return { inicio: corte(x0), fin: corte(x1) };
  };
  return {
    'Perimetral A': perimetral(a, -1),
    'Central A': central(-1, 0),
    'Central B': central(0, 1),
    'Central sencilla': central(-1, 1),
    'Central fusionado': central(-1, 1),
    'Perimetral B': perimetral(b, 1)
  };
}

function seccion(c: Cuadra, g: Guias, f: number): Record<CarrilGeometrico, Linea> {
  const geometria = geometriaCarriles(c, g);
  const t = Math.max(0, Math.min(1, f));
  return Object.fromEntries(Object.entries(geometria).map(([carril, e]) => [carril, [
    lerp(e.inicio[0], e.fin[0], t), lerp(e.inicio[1], e.fin[1], t)
  ]])) as Record<CarrilGeometrico, Linea>;
}

// Coordenada longitudinal de un punto, medida perpendicularmente a los cortes
// de ese carril. Coincide con la fracción usada para construir los polígonos.
function proyeccionCarril(c: Cuadra, g: Guias, carril: CarrilBase) {
  const m = marcoCuadra(c);
  const e = geometriaCarriles(c, g)[carril];
  const a = m.local(e.inicio[0]), b = m.local(e.inicio[1]);
  const fin = m.local(e.fin[0]);
  const nx = b[1] - a[1], ny = a[0] - b[0];
  const denominador = (fin[0] - a[0]) * nx + (fin[1] - a[1]) * ny;
  const largo = Math.abs(denominador) / Math.max(1e-9, Math.hypot(nx, ny));
  return { largo, fraccion(p: Coordenada) {
    const q = m.local(p);
    return Math.abs(denominador) < 1e-9 ? 0 :
        ((q[0] - a[0]) * nx + (q[1] - a[1]) * ny) / denominador;
  } };
}

// No permitir invertir una orilla o cruzar las dos guías. Acortarlas es válido.
function guiasValidas(c: Cuadra, g: Guias): boolean {
  const m = marcoCuadra(c);
  const a = g.a.map(m.local), b = g.b.map(m.local);
  if ([a, b].some(l => l[1][0] - l[0][0] < 0.5)) return false;
  const y = (l: Coordenada[], x: number) => l[0][1] +
      (x - l[0][0]) * (l[1][1] - l[0][1]) / (l[1][0] - l[0][0]);
  return [m.largo * c.recorte / 100, m.largo * (1 - c.recorte / 100), ...limitesCentrales(c, m.largo)]
      .every(x => y(b, x) - y(a, x) >= 0.5);
}

function carrilesConfigurados(c: Cuadra): CarrilBase[] {
  if (c.modoCentral === 'ninguna') return ['Perimetral A', 'Perimetral B'];
  return c.modoCentral !== 'sencilla'
      ? [
        'Perimetral A',
        'Central A',
        'Central B',
        'Perimetral B'
      ]
      : [
        'Perimetral A',
        'Central sencilla',
        'Perimetral B'
      ];
}

function carrilesDe(c: Cuadra): CarrilBase[] {
  return carrilesConfigurados(c).filter(
      carril => !c.carrilesDesactivados.includes(carril)
  );
}

function esCentral(c: Carril): boolean {
  return (
      c !== 'Perimetral A' &&
      c !== 'Perimetral B' &&
      c !== 'Irregular'
  );
}

// --------------------------------------------------
// PIEZAS INTERNAS DE LOS PUESTOS
// --------------------------------------------------

function piezas(p: Puesto): Parte[] {
  if (p.carril === 'Irregular') return [];
  return p.partes?.length
      ? p.partes
      : [{
        id: p.id,
        carril: p.carril as CarrilBase,
        desde: p.desde,
        hasta: p.hasta
      }];
}

function piezasOcupando(
    p: Puesto,
    carril: CarrilBase
): Parte[] {
  return piezas(p).filter(
      x => x.carril === carril
  );
}

// Si una fusión ocupa dos filas, recupera únicamente las piezas
// de la fila que se conserva. No borra puestos ajenos al carril.
function puestosSinCarril(puestos: Puesto[], carril: CarrilBase): Puesto[] {
  return puestos.flatMap(p => {
    const partes = piezas(p);
    if (!partes.some(x => x.carril === carril)) return [p];
    return partes.filter(x => x.carril !== carril).map(x => ({ ...x }));
  });
}

function minimo(c: Cuadra, g: Guias, carril: CarrilBase): number {
  const largo = proyeccionCarril(c, g, carril).largo;
  return Math.max(0.005, 1.5 / Math.max(largo, 0.001));
}

// --------------------------------------------------
// COMPROBAR ADYACENCIA
// --------------------------------------------------

// Dos puestos se consideran adyacentes cuando
// comparten un lado, no solamente una esquina.
//
// Permite:
// - Puestos consecutivos de la misma fila.
// - Puestos enfrentados de Central A y Central B.
//
// No permite fusionar a través de los pasillos.

function sonAdyacentes(
    a: Parte,
    b: Parte
): boolean {
  if (a.carril === b.carril) {
    return (
        Math.abs(a.hasta - b.desde) <= TOL ||
        Math.abs(b.hasta - a.desde) <= TOL
    );
  }

  const enfrentadas =
      (
          a.carril === 'Central A' &&
          b.carril === 'Central B'
      ) ||
      (
          a.carril === 'Central B' &&
          b.carril === 'Central A'
      );

  return (
      enfrentadas &&
      Math.min(a.hasta, b.hasta) -
      Math.max(a.desde, b.desde) > TOL
  );
}

// Verifica que todas las piezas seleccionadas
// formen una zona conectada.
//
// No exige que las divisiones de ambas filas
// centrales coincidan.

function validarFusion(
    c: Cuadra,
    ids: string[]
): {
  valido: boolean;
  razon: string;
  partes: Parte[];
} {
  const elegidos = c.puestos.filter(
      p => ids.includes(p.id)
  );

  if (elegidos.length < 2) {
    return {
      valido: false,
      razon: 'Selecciona al menos dos puestos.',
      partes: []
    };
  }

  if (elegidos.some(tieneDatosComerciales)) {
    return { valido: false, razon: 'Retira los datos comerciales y activa los puestos antes de fusionarlos.', partes: [] };
  }
  if (elegidos.some(p => p.carril === 'Irregular')) {
    return { valido: false, razon: 'Los puestos irregulares se editan mediante sus vértices y no se fusionan con puestos de carril.', partes: [] };
  }

  const todas = elegidos.flatMap(piezas);

  const vistos = new Set<number>([0]);
  const cola = [0];

  while (cola.length) {
    const i = cola.shift()!;

    for (let j = 0; j < todas.length; j++) {
      if (
          !vistos.has(j) &&
          sonAdyacentes(todas[i], todas[j])
      ) {
        vistos.add(j);
        cola.push(j);
      }
    }
  }

  if (vistos.size !== todas.length) {
    return {
      valido: false,
      razon:
          'Los puestos seleccionados no forman una superficie ' +
          'continua. Selecciona también los que faltan entre ellos.',
      partes: todas
    };
  }

  return {
    valido: true,
    razon: '',
    partes: todas
  };
}

// --------------------------------------------------
// GEOMETRÍA DE UN PUESTO
// --------------------------------------------------

function poligonoParte(
    c: Cuadra,
    g: Guias,
    p: Parte
) {
  const a = seccion(c, g, p.desde)[p.carril];

  const b = seccion(c, g, p.hasta)[p.carril];

  return turf.polygon([
    [
      a[0],
      b[0],
      b[1],
      a[1],
      a[0]
    ]
  ]);
}

function figuraPuesto(
    c: Cuadra,
    g: Guias,
    p: Puesto
) {
  if (p.carril === 'Irregular' && p.vertices) return poligono(p.vertices);
  const partes = piezas(p);

  const poligonos = partes.map(
      x => poligonoParte(c, g, x)
  );

  if (poligonos.length === 1) {
    return poligonos[0];
  }

  try {
    // Turf elimina los límites internos y crea
    // un único polígono, incluso si queda en L.
    return (
        turf.union(
            turf.featureCollection(poligonos)
        ) ??
        turf.multiPolygon(
            poligonos.map(x => x.geometry.coordinates)
        )
    );

  } catch (error) {
    console.warn(
        'No fue posible unir visualmente el polígono:',
        error
    );

    return turf.multiPolygon(
        poligonos.map(x => x.geometry.coordinates)
    );
  }
}

// --------------------------------------------------
// COMPROBAR SOLAPES
// --------------------------------------------------

function comprobarSolapes(
    puestos: Puesto[]
): boolean {
  const todas = puestos.flatMap(piezas);

  for (let i = 0; i < todas.length; i++) {
    for (let j = i + 1; j < todas.length; j++) {
      if (
          todas[i].carril === todas[j].carril &&
          Math.min(
              todas[i].hasta,
              todas[j].hasta
          ) -
          Math.max(
              todas[i].desde,
              todas[j].desde
          ) > TOL
      ) {
        return true;
      }
    }
  }

  return false;
}

// --------------------------------------------------
// PUESTOS IRREGULARES: GEOMETRÍA Y VALIDACIÓN
// --------------------------------------------------

function validarVerticesIrregulares(vertices: Coordenada[]): string | null {
  if (vertices.length < 3) return 'Marca al menos tres vértices.';
  if (vertices.some(v => !Number.isFinite(v[0]) || !Number.isFinite(v[1]) || Math.abs(v[1]) >= 90)) {
    return 'Los vértices deben tener coordenadas válidas.';
  }
  if (new Set(vertices.map(v => v.join(','))).size !== vertices.length) {
    return 'No repitas vértices. Usa «Cerrar puesto» para cerrar el polígono.';
  }
  try {
    const figura = poligono(vertices);
    if (turf.kinks(figura).features.length) return 'Los lados del puesto no pueden cruzarse.';
    if (turf.area(figura) < 0.01) return 'El polígono debe tener una superficie válida.';
    return null;
  } catch {
    return 'No se pudo construir el polígono. Revisa sus vértices.';
  }
}

// Traslación rígida en el plano Web Mercator del mapa, sin rotar ni
// redimensionar. La diferencia métrica por latitud es despreciable a escala de cuadra.
function trasladarVerticesIrregulares(vertices: Coordenada[], origen: Coordenada,
    destino: Coordenada): Coordenada[] {
  const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
  const latitud = (y: number) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180 / Math.PI;
  const dx = destino[0] - origen[0];
  const dy = mercY(destino[1]) - mercY(origen[1]);
  if (dx === 0 && dy === 0) return vertices.map((v): Coordenada => [v[0], v[1]]);
  return vertices.map((v): Coordenada => [v[0] + dx, latitud(mercY(v[1]) + dy)]);
}

// Punto más próximo sobre un segmento en píxeles de pantalla.
function proyectarSobreSegmento(p: {x: number; y: number}, a: {x: number; y: number},
    b: {x: number; y: number}) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const largo2 = dx * dx + dy * dy;
  if (largo2 < 1e-9) return null;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / largo2));
  const x = a.x + t * dx, y = a.y + t * dy;
  return { x, y, t, distancia: Math.hypot(p.x - x, p.y - y),
    distanciaExtremos: Math.min(t, 1 - t) * Math.sqrt(largo2) };
}

function buscarBordeIrregular(vertices: Coordenada[], punto: {x: number; y: number},
    proyectar: (v: Coordenada) => {x: number; y: number}) {
  const pantalla = vertices.map(proyectar);
  let mejor: (NonNullable<ReturnType<typeof proyectarSobreSegmento>> & {lado: number}) | null = null;
  for (let lado = 0; lado < pantalla.length; lado++) {
    const q = proyectarSobreSegmento(punto, pantalla[lado], pantalla[(lado + 1) % pantalla.length]);
    if (q && (!mejor || q.distancia < mejor.distancia)) mejor = { ...q, lado };
  }
  return mejor && mejor.distancia <= TOL_BORDE_PX &&
      mejor.distanciaExtremos >= MIN_DISTANCIA_VERTICE_PX ? mejor : null;
}

function insertarVerticeIrregular(vertices: Coordenada[], lado: number, punto: Coordenada): Coordenada[] | null {
  if (!Number.isInteger(lado) || lado < 0 || lado >= vertices.length) return null;
  return [...vertices.slice(0, lado + 1), punto, ...vertices.slice(lado + 1)];
}

function quitarVerticeIrregular(vertices: Coordenada[], indice: number): Coordenada[] | null {
  if (vertices.length <= 3 || !Number.isInteger(indice) || indice < 0 || indice >= vertices.length) return null;
  return vertices.filter((_, i) => i !== indice);
}

// Comprueba también los puestos de otras cuadras. Compartir un borde sí se permite.
function conflictoIrregular(proyecto: Proyecto, ancho: number): string | null {
  if (!proyecto.cuadras.some(c => c.puestos.some(p => p.carril === 'Irregular'))) return null;
  try {
    const figuras = proyecto.cuadras.flatMap(c => {
      const g = obtenerGuias(c, ancho);
      return c.puestos.map(p => {
        const figura = figuraPuesto(c, g, p);
        return { p, figura, caja: turf.bbox(figura) };
      });
    });
    for (let i = 0; i < figuras.length; i++) {
      const a = figuras[i];
      if (a.p.carril !== 'Irregular') continue;
      for (let j = 0; j < figuras.length; j++) {
        const b = figuras[j];
        if (i === j || (b.p.carril === 'Irregular' && j < i)) continue;
        if (a.caja[2] <= b.caja[0] || b.caja[2] <= a.caja[0] ||
            a.caja[3] <= b.caja[1] || b.caja[3] <= a.caja[1]) continue;
        const interseccion = turf.intersect(turf.featureCollection([a.figura, b.figura]));
        if (interseccion && turf.area(interseccion) > 0.001) {
          const refs = referenciasPuestos(proyecto.tianguis,proyecto.cuadras,ancho);
          return `El cambio solaparía los puestos ${refs.get(a.p.id) ?? 'sin referencia'} y ${refs.get(b.p.id) ?? 'sin referencia'}. Ajusta su posición.`;
        }
      }
    }
    return null;
  } catch {
    return 'No se pudo comprobar la geometría de los puestos. No se aplicó el cambio.';
  }
}

// Proyecta sobre el carril únicamente la intersección real con cada irregular.
// Se reserva todo el ancho del carril en esos intervalos para que los puestos
// regulares sigan siendo regulares. Un MultiPolygon conserva huecos separados.
type Intervalo = { desde: number; hasta: number };
function intervalosIrregulares(proyecto: Proyecto, c: Cuadra, g: Guias,
    carril: CarrilBase): Intervalo[] {
  const banda = poligonoParte(c, g, { id: '', carril, desde: 0, hasta: 1 });
  const caja = turf.bbox(banda);
  const proyeccion = proyeccionCarril(c, g, carril);
  const resultado: Intervalo[] = [];
  for (const cuadra of proyecto.cuadras) {
    for (const p of cuadra.puestos) {
      if (p.carril !== 'Irregular' || !p.vertices) continue;
      const figura = poligono(p.vertices);
      const b = turf.bbox(figura);
      if (caja[2] <= b[0] || b[2] <= caja[0] || caja[3] <= b[1] || b[3] <= caja[1]) continue;
      const inter = turf.intersect(turf.featureCollection([banda, figura]));
      if (!inter || turf.area(inter) <= 1e-8) continue;
      const componentes = inter.geometry.type === 'Polygon'
          ? [inter.geometry.coordinates] : inter.geometry.coordinates;
      for (const componente of componentes) {
        const fracciones = componente[0].map(v => proyeccion.fraccion(coord(v)));
        // Un milímetro de margen numérico evita solapes por redondeo en el borde.
        const margen = 0.001 / Math.max(proyeccion.largo, 0.001);
        const desde = Math.max(0, Math.min(...fracciones) - margen);
        const hasta = Math.min(1, Math.max(...fracciones) + margen);
        if (hasta > desde) resultado.push({ desde, hasta });
      }
    }
  }
  return resultado;
}

function huecosCarril(ocupados: Intervalo[], min: number,
    limite: Intervalo = { desde: 0, hasta: 1 }): Intervalo[] {
  const huecos: Intervalo[] = [];
  let cursor = limite.desde;
  for (const p of [...ocupados].sort((a, b) => a.desde - b.desde)) {
    const desde = Math.max(limite.desde, p.desde);
    const hasta = Math.min(limite.hasta, p.hasta);
    if (hasta <= desde) continue;
    if (desde - cursor >= min) huecos.push({ desde: cursor, hasta: desde });
    cursor = Math.max(cursor, hasta);
  }
  if (limite.hasta - cursor >= min) huecos.push({ desde: cursor, hasta: limite.hasta });
  return huecos;
}

// Un irregular interrumpe el espacio utilizable, no la identidad del carril.
// Los tramos se calculan sin considerar los puestos regulares, de modo que el
// botón de cada tramo permanece también cuando ya está lleno (para subdividir).
function opcionesCarril(proyecto: Proyecto, c: Cuadra, g: Guias,
    carril: CarrilBase, punto?: number) {
  const min = minimo(c, g, carril);
  const bloqueos = intervalosIrregulares(proyecto, c, g, carril);
  const tramos = huecosCarril(bloqueos, min);
  const elegidos = punto === undefined ? tramos : tramos.filter(t =>
      punto >= t.desde - TOL && punto <= t.hasta + TOL);
  const ocupados = c.puestos.flatMap(p => piezasOcupando(p, carril));
  const largo = (p: Intervalo) => p.hasta - p.desde;
  const huecos = elegidos.flatMap(t => huecosCarril(ocupados, min, t))
      .sort((a, b) => largo(b) - largo(a) || a.desde - b.desde);
  const divisibles = c.puestos.filter(p => p.carril === carril && !p.partes &&
      largo(p) >= 2 * min && elegidos.some(t =>
          p.desde >= t.desde - TOL && p.hasta <= t.hasta + TOL))
      .sort((a, b) => largo(b) - largo(a) || a.desde - b.desde);
  return { min, bloqueos, tramos, huecos, divisibles };
}

// Cuando se prolonga una guía por encima de un obstáculo, sus puestos
// existentes conservan su posición longitudinal en vez de estirarse a
// través del irregular. Las fracciones se recalculan respecto a la guía nueva.
// El espacio recién descubierto queda libre para el botón +.
function conservarPuestosAlProlongar(
    proyecto: Proyecto, c: Cuadra, antes: Guias, despues: Guias,
    carril: CarrilBase
): Puesto[] {
  const vieja = proyeccionCarril(c, antes, carril);
  const nueva = proyeccionCarril(c, despues, carril);
  if (nueva.largo <= vieja.largo + 1e-5 ||
      !c.puestos.some(p => piezasOcupando(p, carril).length)) return c.puestos;
  if (!intervalosIrregulares(proyecto, c, despues, carril).length) return c.puestos;

  const e = geometriaCarriles(c, antes)[carril];
  const inicio = nueva.fraccion(puntoMedio(e.inicio));
  const fin = nueva.fraccion(puntoMedio(e.fin));
  if (fin <= inicio) return c.puestos;
  const proyectar = (f: number) => inicio + f * (fin - inicio);
  const afectadas = c.puestos.flatMap(p => piezasOcupando(p, carril));
  // Si también se recortó el espacio ya ocupado, mantener el comportamiento
  // normal de redimensionado, sujeto a la validación global de solapes.
  const margen = 1e-6 / Math.max(nueva.largo, 0.001);
  if (afectadas.some(p => proyectar(p.desde) < -margen ||
      proyectar(p.hasta) > 1 + margen)) return c.puestos;
  const limitar = (f: number) => Math.max(0, Math.min(1, proyectar(f)));
  const trasladar = (p: Parte): Parte => p.carril !== carril ? p : {
    ...p, desde: limitar(p.desde), hasta: limitar(p.hasta)
  };
  return c.puestos.map(p => {
    if (!piezasOcupando(p, carril).length) return p;
    if (p.partes?.length) {
      const partes = p.partes.map(trasladar);
      return { ...p, partes, desde: Math.min(...partes.map(x => x.desde)),
        hasta: Math.max(...partes.map(x => x.hasta)) };
    }
    return { ...p, desde: limitar(p.desde), hasta: limitar(p.hasta) };
  });
}

// Ambas filas centrales comparten sus estaciones: cualquier remapeo mantiene
// alineadas las piezas de los puestos fusionados entre filas.
function ajustarLongitudCentral(proyecto: Proyecto, c: Cuadra, g: Guias,
    extremos: [number, number]): Cuadra {
  const nuevo: Cuadra = { ...c, limitesCentrales: extremos };
  const [a, b] = limitesCentrales(c);
  const [x, y] = extremos;
  if (x > a + 1e-6 || y < b - 1e-6 || y - x <= b - a + 1e-6) return nuevo;
  const centrales = carrilesDe(c).filter(esCentral);
  if (!centrales.some(carril => intervalosIrregulares(proyecto, nuevo, g, carril).length)) return nuevo;
  const f = (v: number) => Math.max(0, Math.min(1, (a + v * (b - a) - x) / (y - x)));
  return { ...nuevo, puestos: c.puestos.map(p => {
    if (!esCentral(p.carril)) return p;
    if (p.partes?.length) {
      const partes = p.partes.map(q => esCentral(q.carril) ? { ...q, desde: f(q.desde), hasta: f(q.hasta) } : q);
      return { ...p, partes, desde: Math.min(...partes.map(q => q.desde)), hasta: Math.max(...partes.map(q => q.hasta)) };
    }
    return { ...p, desde: f(p.desde), hasta: f(p.hasta) };
  }) };
}

// --------------------------------------------------
// COMPONENTE PRINCIPAL
// --------------------------------------------------

// Ejes: referencias calculadas, nunca sustituyen la geometría de una cuadra.
function ejesDe(t: Tianguis | null): EjeComercial[] {
  return t ? (t.ejes?.length ? t.ejes : [ejeInicial()]) : [];
}
function codigoEje(n: number): string {
  let codigo = '';
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) codigo = String.fromCharCode(65 + (k - 1) % 26) + codigo;
  return codigo;
}
function validarEje(v: Coordenada[]): string | null {
  if (v.length < 2) return 'El eje necesita al menos dos vértices.';
  if (v.some(p => !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || Math.abs(p[1]) >= 90) ||
      new Set(v.map(p => p.join(','))).size !== v.length) return 'Evita coordenadas inválidas o vértices repetidos.';
  if (v.some((p,i) => i > 0 && turf.distance(turf.point(v[i-1]), turf.point(p), { units: 'meters' }) < .05)) return 'Los vértices están demasiado juntos.';
  try { if (turf.kinks(turf.lineString(v)).features.length) return 'El eje no debe cruzarse consigo mismo.'; }
  catch { return 'El trazado del eje no es válido.'; }
  return null;
}
function centroCuadra(c: Cuadra): Coordenada {
  return [(c.tramo.inicio[0]+c.tramo.fin[0])/2,(c.tramo.inicio[1]+c.tramo.fin[1])/2];
}
function posicionEje(v: Coordenada[], p: Coordenada): { orden: number; fuera: boolean } {
  if (v.length < 2) return { orden: p[0], fuera: false };
  const escala = Math.cos(v[0][1] * Math.PI / 180);
  let acumulado = 0, mejorDistancia = Infinity, orden = 0, fuera = false;
  for (let i=0; i<v.length-1; i++) {
    const a=v[i], b=v[i+1];
    const dx=(b[0]-a[0])*escala, dy=b[1]-a[1];
    const largo=Math.hypot(dx,dy);
    if (largo < 1e-12) continue;
    const px=(p[0]-a[0])*escala, py=p[1]-a[1];
    const t=(px*dx+py*dy)/(largo*largo);
    const limitado=Math.max(0,Math.min(1,t));
    const dist=Math.hypot(px-limitado*dx,py-limitado*dy);
    if (dist < mejorDistancia) {
      mejorDistancia=dist;
      const extension = (i===0 && t<0) || (i===v.length-2 && t>1);
      orden=acumulado+(extension?t:limitado)*largo;
      fuera=extension;
    }
    acumulado+=largo;
  }
  return {orden,fuera};
}
function referenciasCuadras(t: Tianguis | null, cuadras: Cuadra[]) {
  const referencias = new Map<string, {codigo: string; fuera: boolean; provisional: boolean}>();
  for (const eje of ejesDe(t)) {
    const orden = cuadras.filter(c => (c.ejeId ?? EJE_INICIAL) === eje.id).map(c => ({c, centro: centroCuadra(c)}))
      .map(x => ({...x, ...posicionEje(eje.vertices,x.centro)}))
      .sort((a,b) => a.orden-b.orden || a.centro[1]-b.centro[1] || a.centro[0]-b.centro[0] || a.c.id.localeCompare(b.c.id));
    orden.forEach((x,i) => referencias.set(x.c.id,{codigo: `${eje.codigo}-C${String(i+1).padStart(2,'0')}`, fuera:x.fuera, provisional:eje.vertices.length<2}));
  }
  return referencias;
}
// A/B son izquierda/derecha mirando en el sentido del eje. Si el eje no
// tiene trazado, se utiliza provisionalmente el sentido de dibujo de la cuadra.
function cuadraInvertida(t: Tianguis | null, c: Cuadra): boolean {
  const eje = ejesDe(t).find(e => e.id === (c.ejeId ?? EJE_INICIAL));
  if (!eje || eje.vertices.length < 2) return false;
  const m = marcoCuadra(c);
  const centro = m.local(centroCuadra(c));
  let distancia = Infinity, sentido = 1;
  for (let i=0; i<eje.vertices.length-1; i++) {
    const a = m.local(eje.vertices[i]), b = m.local(eje.vertices[i+1]);
    const dx = b[0]-a[0], dy = b[1]-a[1], l2 = dx*dx+dy*dy;
    if (l2 < 1e-10) continue;
    const f = Math.max(0,Math.min(1,((centro[0]-a[0])*dx+(centro[1]-a[1])*dy)/l2));
    const d = Math.hypot(centro[0]-a[0]-f*dx,centro[1]-a[1]-f*dy);
    if (d < distancia) { distancia = d; sentido = dx/Math.sqrt(l2); }
  }
  // Una cuadra casi perpendicular al segmento no tiene un sentido inequívoco.
  // Usar las estaciones de sus extremos como desempate.
  if (Math.abs(sentido) < 1e-6) {
    return posicionEje(eje.vertices,c.tramo.fin).orden < posicionEje(eje.vertices,c.tramo.inicio).orden;
  }
  return sentido < 0;
}
const CARRIL_INVERSO: Record<Carril, Carril> = {
  'Perimetral A':'Perimetral B', 'Perimetral B':'Perimetral A',
  'Central A':'Central B', 'Central B':'Central A',
  'Central sencilla':'Central sencilla', 'Central fusionado':'Central fusionado', 'Irregular':'Irregular'
};
const CODIGOS_CARRIL: Record<Carril,string> = {
  'Perimetral A':'PA', 'Perimetral B':'PB', 'Central A':'CA', 'Central B':'CB',
  'Central sencilla':'CS', 'Central fusionado':'CF', 'Irregular':'IR'
};
function nombreCarrilEspacial(t: Tianguis | null,c: Cuadra,carril: Carril): Carril {
  return cuadraInvertida(t,c) ? CARRIL_INVERSO[carril] : carril;
}
function codigoTianguis(t: Tianguis | null): string {
  return t ? t.id.replace(/^T(\d+)$/,(_,n:string)=>`T${n.padStart(2,'0')}`) : 'T?';
}
// Estación del centro de un puesto en el marco original de la cuadra.
// En los irregulares se usa el centro medio de sus vértices. En las fusiones,
// el centro del intervalo ocupado por sus piezas, sin subdividir el puesto.
function estacionPuesto(c: Cuadra, p: Puesto, geometria: ReturnType<typeof geometriaCarriles>): number {
  const m = marcoCuadra(c);
  if (p.carril === 'Irregular' && p.vertices?.length) {
    return p.vertices.reduce((s,v)=>s+m.local(v)[0],0)/p.vertices.length;
  }
  const xs = piezas(p).flatMap(q => {
    const e = geometria[q.carril];
    const a = puntoMedio(e.inicio), b = puntoMedio(e.fin);
    return [m.local(lerp(a,b,q.desde))[0],m.local(lerp(a,b,q.hasta))[0]];
  });
  return xs.length ? (Math.min(...xs)+Math.max(...xs))/2 : 0;
}
function referenciasPuestos(t: Tianguis | null, cuadras: Cuadra[], ancho: number,
    refs = referenciasCuadras(t,cuadras)): Map<string,string> {
  const resultado = new Map<string,string>();
  for (const c of cuadras) {
    if (!c.puestos.length) continue;
    const inversa = cuadraInvertida(t,c);
    const geometria = geometriaCarriles(c,obtenerGuias(c,ancho));
    const grupos = new Map<string,{p:Puesto;orden:number}[]>();
    for (const p of c.puestos) {
      const codigo = CODIGOS_CARRIL[inversa ? CARRIL_INVERSO[p.carril] : p.carril];
      const grupo = grupos.get(codigo) ?? [];
      grupo.push({p,orden:estacionPuesto(c,p,geometria)*(inversa?-1:1)});
      grupos.set(codigo,grupo);
    }
    for (const [codigo,grupo] of grupos) {
      grupo.sort((a,b)=>a.orden-b.orden || a.p.id.localeCompare(b.p.id));
      grupo.forEach(({p},i)=>resultado.set(p.id,`${codigoTianguis(t)}-${refs.get(c.id)?.codigo ?? c.id}-${codigo}-${String(i+1).padStart(3,'0')}`));
    }
  }
  return resultado;
}
function referenciaPuestoActual(proyecto: Proyecto, id: string): string {
  return referenciasPuestos(proyecto.tianguis,proyecto.cuadras,proyecto.anchoVisual ?? 1.75).get(id) ?? 'sin referencia';
}

// Catálogo global, independiente de la distribución activa y su historial geométrico.
type CategoriaComercial = { id: string; nombre: string; color: string };
const ALMACEN_CATEGORIAS = 'marchantitos-categorias-v1';
const COLOR_CATEGORIA = '#287f68';
function claveCategoria(nombre: string) {
  return nombre.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');
}
function validarCategoria(lista: CategoriaComercial[], nombre: string, color: string, id: string | null): string | null {
  const clave = claveCategoria(nombre);
  if (!clave) return 'Introduce el nombre de la categoría.';
  if (nombre.trim().length > 80) return 'El nombre debe tener como máximo 80 caracteres.';
  if (!/^#[0-9a-f]{6}$/i.test(color)) return 'Selecciona un color válido.';
  if (clave === 'sin categoria') return 'El nombre «Sin categoría» está reservado por el sistema.';
  if (color.toLowerCase() === COLOR_SIN_CATEGORIA) return 'Ese gris está reservado para los puestos sin categoría. Selecciona otro color.';
  if (lista.some(c => c.id !== id && claveCategoria(c.nombre) === clave)) return 'Ya existe una categoría con ese nombre.';
  return null;
}
function cargarCategorias(): { datos: CategoriaComercial[]; error: string } {
  try {
    const raw = localStorage.getItem(ALMACEN_CATEGORIAS);
    if (raw === null) return { datos: [], error: '' };
    const datos: unknown = JSON.parse(raw);
    if (!Array.isArray(datos) || !datos.every(c => c && typeof c.id === 'string' && ES_UUID.test(c.id) &&
        typeof c.nombre === 'string' && !!claveCategoria(c.nombre) && typeof c.color === 'string' && /^#[0-9a-f]{6}$/i.test(c.color)) ||
        new Set(datos.map(c => c.id)).size !== datos.length || new Set(datos.map(c => claveCategoria(c.nombre))).size !== datos.length) {
      throw new Error('Catálogo no válido');
    }
    return { datos, error: '' };
  } catch {
    return { datos: [], error: 'No se pudo leer el catálogo local. No se sobrescribirán sus datos. Revisa el almacenamiento antes de continuar.' };
  }
}
function SeccionPanel({ titulo, children, inicial = false, activa = false }: {
  titulo: string; children: ReactNode; inicial?: boolean; activa?: boolean;
}) {
  const [abierta, setAbierta] = useState(inicial);
  useEffect(() => { if (activa) setAbierta(true); }, [activa]);
  const visible = abierta || activa;
  return <section className="seccion-panel">
    <h4><button type="button" className="seccion-panel-toggle" aria-expanded={visible}
        disabled={activa} title={activa ? 'Sección abierta mientras editas' : undefined}
        onClick={() => setAbierta(v => !v)}>
      <span>{titulo}</span><span className="seccion-panel-flecha" aria-hidden="true">{visible ? '⌃' : '⌄'}</span>
    </button></h4>
    <div className="seccion-panel-contenido" hidden={!visible}>{children}</div>
  </section>;
}
function CatalogoCategorias({ inicial, categorias, setCategorias, enUso }: {
  inicial: ReturnType<typeof cargarCategorias>; categorias: CategoriaComercial[];
  setCategorias: (datos: CategoriaComercial[]) => void;
  enUso: (id: string) => boolean;
}) {
  const [busqueda, setBusqueda] = useState('');
  const [edicion, setEdicion] = useState<{ id: string | null; nombre: string; color: string } | null>(null);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const resultados = categorias.filter(c => claveCategoria(c.nombre).includes(claveCategoria(busqueda)))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  function persistir(datos: CategoriaComercial[]) {
    if (inicial.error) return false;
    try { localStorage.setItem(ALMACEN_CATEGORIAS, JSON.stringify(datos)); }
    catch { setError('No se pudo guardar el catálogo. No se aplicaron los cambios.'); return false; }
    setCategorias(datos); setError(''); return true;
  }
  function guardar() {
    if (!edicion || inicial.error) return;
    const nombre = edicion.nombre.trim().replace(/\s+/g, ' ');
    const errorValidacion = validarCategoria(categorias, nombre, edicion.color, edicion.id);
    if (errorValidacion) { setError(errorValidacion); return; }
    const categoria = { id: edicion.id ?? nuevoUUID(), nombre, color: edicion.color.toLowerCase() };
    const datos = edicion.id ? categorias.map(c => c.id === edicion.id ? categoria : c) : [...categorias, categoria];
    if (persistir(datos)) { setEdicion(null); setBusqueda(''); setAviso('Categoría guardada.'); }
  }
  function eliminar(c: CategoriaComercial) {
    if (enUso(c.id)) { setError('La categoría está vinculada a puestos actuales o recuperables mediante el historial. Retira las asignaciones y, si procede, inicia una nueva sesión antes de eliminarla.'); return; }
    if (!window.confirm(`¿Eliminar la categoría «${c.nombre}»?`)) return;
    if (persistir(categorias.filter(a => a.id !== c.id))) {
      setAviso('Categoría eliminada.');
      if (edicion?.id === c.id) setEdicion(null);
    }
  }
  return <section className="catalogo-categorias" aria-labelledby="titulo-categorias">
    <div className="catalogo-cabecera"><h3 id="titulo-categorias">Categorías comerciales</h3></div>
    <p className="nota">Catálogo común a todos los tianguis. Crea las categorías que utilizarás para clasificar los puestos.</p>
    {inicial.error ? <p className="catalogo-error" role="alert">{inicial.error}</p> : <>
      <div className="catalogo-barra">
        <input type="search" aria-label="Buscar categoría" placeholder="Buscar categoría…" value={busqueda} onChange={e => setBusqueda(e.target.value)}/>
        <button type="button" disabled={!!edicion} onClick={() => { setEdicion({ id: null, nombre: '', color: COLOR_CATEGORIA }); setError(''); setAviso(''); }}>＋ Nueva</button>
      </div>
      {edicion && <form className="catalogo-form" onSubmit={e => { e.preventDefault(); guardar(); }}>
        <strong>{edicion.id ? 'Editar categoría' : 'Nueva categoría'}</strong>
        <label htmlFor="categoria-nombre">Nombre</label>
        <input id="categoria-nombre" type="text" autoFocus required maxLength={80} value={edicion.nombre} placeholder="Ej. Frutas y verduras" onChange={e => setEdicion({ ...edicion, nombre: e.target.value })}/>
        <label htmlFor="categoria-color">Color de identificación</label>
        <div className="catalogo-color"><input id="categoria-color" type="color" value={edicion.color} onChange={e => setEdicion({ ...edicion, color: e.target.value })}/><span>{edicion.color.toUpperCase()}</span></div>
        <p className="nota">El gris #B4BCC5 identifica exclusivamente a los puestos sin categoría.</p>
        <div className="catalogo-acciones"><button type="button" onClick={() => { setEdicion(null); setError(''); }}>Cancelar</button><button className="catalogo-guardar" type="submit">Guardar</button></div>
      </form>}
      {error && <p role="alert" className="catalogo-error">{error}</p>}
      {aviso && <p role="status" className="mensaje">{aviso}</p>}
      <div className="catalogo-lista">
        {resultados.map(c => <div className="catalogo-fila" key={c.id}>
          <span className="catalogo-muestra" style={{ backgroundColor: c.color }} aria-label={`Color ${c.color}`}/>
          <span className="catalogo-nombre">{c.nombre}{c.color.toLowerCase() === COLOR_SIN_CATEGORIA && <small className="catalogo-error"> · Cambia el color reservado</small>}</span>
          <button type="button" disabled={!!edicion} onClick={() => { setEdicion({ ...c }); setAviso(''); setError(''); }}>Editar</button>
          <button type="button" className="catalogo-eliminar" disabled={!!edicion} onClick={() => eliminar(c)}>Eliminar</button>
        </div>)}
        {!resultados.length && <p className="nota catalogo-vacio">{categorias.length ? 'No hay coincidencias.' : 'Aún no hay categorías. Crea la primera para comenzar.'}</p>}
      </div>
      <p className="nota">Guardado local automático. Asigna las categorías desde la ficha del puesto.</p>
    </>}
  </section>;
}

// Catálogo independiente: código monotónico, UUID estable y sin datos personales sensibles.
type Comerciante = { id: string; codigo: string; nombre: string; observaciones: string };
type RegistroComerciantes = { siguiente: number; datos: Comerciante[] };
const ALMACEN_COMERCIANTES = 'marchantitos-comerciantes-v1';
function codigoComerciante(n: number): string { return `COM-${String(n).padStart(4, '0')}`; }
function cargarComerciantes(): { registro: RegistroComerciantes; error: string } {
  const vacio = { siguiente: 1, datos: [] as Comerciante[] };
  try {
    const raw = localStorage.getItem(ALMACEN_COMERCIANTES);
    if (raw === null) return { registro: vacio, error: '' };
    const r = JSON.parse(raw) as RegistroComerciantes;
    if (!r || !Number.isSafeInteger(r.siguiente) || r.siguiente < 1 || !Array.isArray(r.datos) ||
      !r.datos.every(c => c && typeof c.id === 'string' && ES_UUID.test(c.id) &&
        typeof c.codigo === 'string' && /^COM-\d{4,}$/.test(c.codigo) &&
        Number(c.codigo.slice(4)) >= 1 && Number(c.codigo.slice(4)) < r.siguiente &&
        typeof c.nombre === 'string' && !!c.nombre.trim() && typeof c.observaciones === 'string') ||
      new Set(r.datos.map(c => c.id)).size !== r.datos.length || new Set(r.datos.map(c => c.codigo)).size !== r.datos.length) {
      throw new Error('Catálogo no válido');
    }
    return { registro: r, error: '' };
  } catch {
    return { registro: vacio, error: 'No se pudo leer el catálogo de comerciantes. Se conservará el almacenamiento original.' };
  }
}
function guardarComerciante(registro: RegistroComerciantes, edicion: { id: string | null; nombre: string; observaciones: string }): RegistroComerciantes {
  const nombre = edicion.nombre.trim().replace(/\s+/g, ' ');
  const observaciones = edicion.observaciones.trim();
  if (!nombre || nombre.length > 100 || observaciones.length > 500) throw new Error('Introduce un nombre o alias válido (hasta 100 caracteres) y observaciones de hasta 500 caracteres.');
  if (edicion.id !== null) {
    if (!registro.datos.some(c => c.id === edicion.id)) throw new Error('El comerciante ya no existe.');
    return { ...registro, datos: registro.datos.map(c => c.id === edicion.id ? { ...c, nombre, observaciones } : c) };
  }
  if (!Number.isSafeInteger(registro.siguiente + 1)) throw new Error('No quedan códigos disponibles.');
  return { siguiente: registro.siguiente + 1, datos: [...registro.datos, { id: nuevoUUID(), codigo: codigoComerciante(registro.siguiente), nombre, observaciones }] };
}
function CatalogoComerciantes({ inicial, registro, setRegistro, asignaciones, enUso }: {
  inicial: ReturnType<typeof cargarComerciantes>; registro: RegistroComerciantes;
  setRegistro: (r: RegistroComerciantes) => void; asignaciones: AsignacionPuesto[];
  enUso: (id: string) => boolean;
}) {
  const [busqueda, setBusqueda] = useState('');
  const [edicion, setEdicion] = useState<{ id: string | null; nombre: string; observaciones: string } | null>(null);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const resultados = registro.datos.filter(c => claveCategoria(`${c.codigo} ${c.nombre}`).includes(claveCategoria(busqueda)))
    .sort((a,b) => a.nombre.localeCompare(b.nombre,'es') || a.codigo.localeCompare(b.codigo,'es'));
  function persistir(r: RegistroComerciantes) {
    if (inicial.error) return false;
    try { localStorage.setItem(ALMACEN_COMERCIANTES, JSON.stringify(r)); }
    catch { setError('No se pudo guardar el catálogo. No se aplicaron los cambios.'); return false; }
    setRegistro(r); setError(''); return true;
  }
  function guardar() {
    if (!edicion) return;
    try {
      if (persistir(guardarComerciante(registro, edicion))) {
        setEdicion(null); setBusqueda(''); setAviso('Comerciante guardado.');
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar.'); }
  }
  function eliminar(c: Comerciante) {
    if (enUso(c.id)) { setError('El comerciante está asignado a puestos actuales o recuperables mediante el historial. Retira las asignaciones y, si procede, inicia una nueva sesión antes de eliminarlo.'); return; }
    if (window.confirm(`¿Eliminar al comerciante «${c.nombre}» (${c.codigo})?`)) {
      if (persistir({ ...registro, datos: registro.datos.filter(a => a.id !== c.id) })) setAviso('Comerciante eliminado.');
    }
  }
  return <section className="catalogo-comerciantes" aria-labelledby="titulo-comerciantes">
    <div className="catalogo-cabecera"><h3 id="titulo-comerciantes">Comerciantes</h3></div>
    <p className="nota">Registra un comerciante una sola vez, independientemente de los tianguis en los que trabaje.</p>
    {inicial.error ? <p className="catalogo-error" role="alert">{inicial.error}</p> : <>
      <div className="catalogo-barra">
        <input type="search" aria-label="Buscar comerciante" placeholder="Nombre, alias o código…" value={busqueda} onChange={e => setBusqueda(e.target.value)}/>
        <button type="button" disabled={!!edicion} onClick={() => { setEdicion({ id: null, nombre: '', observaciones: '' }); setError(''); setAviso(''); }}>＋ Nuevo</button>
      </div>
      {edicion && <form className="catalogo-form" onSubmit={e => { e.preventDefault(); guardar(); }}>
        <strong>{edicion.id ? 'Editar comerciante' : 'Nuevo comerciante'}</strong>
        <p className="nota">{edicion.id ? registro.datos.find(c => c.id === edicion.id)?.codigo : codigoComerciante(registro.siguiente)}</p>
        <label htmlFor="comerciante-nombre">Nombre o alias</label>
        <input id="comerciante-nombre" type="text" required maxLength={100} autoFocus placeholder="Ej. Calzado Pedro" value={edicion.nombre} onChange={e => setEdicion({ ...edicion, nombre: e.target.value })}/>
        <label htmlFor="comerciante-observaciones">Observaciones (opcional)</label>
        <textarea id="comerciante-observaciones" rows={3} maxLength={500} placeholder="Información comercial adicional" value={edicion.observaciones} onChange={e => setEdicion({ ...edicion, observaciones: e.target.value })}/>
        <div className="catalogo-acciones"><button type="button" onClick={() => { setEdicion(null); setError(''); }}>Cancelar</button><button type="submit" className="catalogo-guardar">Guardar</button></div>
      </form>}
      {error && <p role="alert" className="catalogo-error">{error}</p>}
      {aviso && <p role="status" className="mensaje">{aviso}</p>}
      {resultados.map(c => <div className="catalogo-fila" key={c.id}>
        <span className="comerciante-icono" aria-hidden="true">{c.nombre.slice(0,1).toUpperCase()}</span>
        <div className="catalogo-nombre"><strong>{c.nombre}</strong><div className="nota">{c.codigo}</div>{c.observaciones && <div className="nota comerciante-observaciones">{c.observaciones}</div>}
          <details className="asignaciones-comerciante"><summary>Puestos asociados</summary>
            {asignaciones.filter(a => a.comercianteId === c.id).map(a => <div key={`${a.tianguisId}-${a.puestoId}`} className="asignacion-fila"><strong>{a.tianguis}</strong><span>{a.codigo}{a.nombre ? ` · ${a.nombre}` : ''}</span><small>{a.dias.join(', ')} · {a.publicado ? 'Publicado' : 'Borrador'} · {a.activo ? 'Activo' : 'Inactivo'}</small></div>)}
            {!asignaciones.some(a => a.comercianteId === c.id) && <p className="nota">Sin puestos asignados.</p>}
          </details></div>
        <button type="button" disabled={!!edicion} onClick={() => { setEdicion({ id:c.id, nombre:c.nombre, observaciones:c.observaciones }); setError(''); setAviso(''); }}>Editar</button>
        <button type="button" className="catalogo-eliminar" disabled={!!edicion} onClick={() => eliminar(c)}>Eliminar</button>
      </div>)}
      {!resultados.length && <p className="nota catalogo-vacio">{registro.datos.length ? 'No hay coincidencias.' : 'Aún no hay comerciantes. Crea el primero para comenzar.'}</p>}
      <p className="nota">Guardado local automático. Un comerciante puede tener puestos en diferentes tianguis.</p>
    </>}
  </section>;
}

function colorPuesto(p: Puesto, modo: ModoColorPuestos, categorias: CategoriaComercial[]): string {
  if (modo === 'carriles') return COLORES[p.carril];
  const color = categorias.find(c => c.id === p.categoriaId)?.color;
  // Si una categoría anterior ya usaba el nuevo gris reservado, no se confunde
  // con un puesto sin categoría. Su registro se conserva y se pide corregirlo.
  return color?.toLowerCase() === COLOR_SIN_CATEGORIA ? '#d1d5db' : color ?? COLOR_SIN_CATEGORIA;
}

type DatosComerciales = Pick<Puesto, 'categoriaId' | 'comercianteId' | 'nombreComercial' | 'descripcionComercial' | 'aperturaParticular' | 'cierreParticular' | 'aceptaTarjeta' | 'contactoComercial' | 'activo'>;
function puestoActivo(p: Puesto): boolean { return p.activo !== false; }
// Regla que aplicará también la futura interfaz del visitante.
function puestoVisibleVisitante(t: Tianguis, p: Puesto): boolean { return t.estado === 'publicado' && puestoActivo(p); }
function tieneDatosComerciales(p: Puesto): boolean {
  return !!(p.categoriaId || p.comercianteId || p.nombreComercial || p.descripcionComercial || p.aperturaParticular || p.cierreParticular || p.aceptaTarjeta || p.contactoComercial) || !puestoActivo(p);
}
function catalogoEnUso(proyectos: Proyecto[], campo: 'categoriaId' | 'comercianteId', id: string): boolean {
  return proyectos.some(pr => distribuciones(pr).some(d => d.cuadras.some(c => c.puestos.some(p => p[campo] === id))));
}
type AsignacionPuesto = { puestoId: string; comercianteId: string; tianguisId: string; tianguis: string; codigo: string; nombre: string; dias: string[]; publicado: boolean; activo: boolean };
function asignacionesComerciales(pr: Proyecto): AsignacionPuesto[] {
  return distribuciones(pr).flatMap(d => {
    if (!d.cuadras.some(c=>c.puestos.some(p=>p.comercianteId))) return [];
    const codigos = referenciasPuestos(d.tianguis, d.cuadras, d.anchoVisual ?? 1.75);
    return d.cuadras.flatMap(c => c.puestos.filter(p => !!p.comercianteId).map(p => ({
      puestoId: p.id, comercianteId: p.comercianteId!, tianguisId: d.tianguis.id, tianguis: d.tianguis.nombre,
      codigo: codigos.get(p.id) ?? 'Sin referencia', nombre: p.nombreComercial ?? '', dias: d.tianguis.dias,
      publicado: d.tianguis.estado === 'publicado', activo: puestoActivo(p)
    })));
  }).sort((a,b) => a.tianguis.localeCompare(b.tianguis,'es') || a.codigo.localeCompare(b.codigo,'es',{numeric:true}));
}
function validarDatosPuesto(datos: DatosComerciales, categorias: CategoriaComercial[], comerciantes: Comerciante[]): string | null {
  if (datos.categoriaId && !categorias.some(c => c.id === datos.categoriaId && c.color.toLowerCase() !== COLOR_SIN_CATEGORIA)) return 'Selecciona una categoría válida. Corrige primero cualquier color reservado en el catálogo.';
  if (datos.comercianteId && !comerciantes.some(c => c.id === datos.comercianteId)) return 'Selecciona un comerciante existente.';
  if (!!datos.aperturaParticular !== !!datos.cierreParticular) return 'Introduce ambas horas del horario particular o deja las dos vacías.';
  if (datos.aperturaParticular && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(datos.aperturaParticular) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(datos.cierreParticular ?? '') || datos.aperturaParticular === datos.cierreParticular)) return 'El horario particular debe contener dos horas válidas y diferentes.';
  if ((datos.nombreComercial?.length ?? 0)>100 || (datos.descripcionComercial?.length ?? 0)>500 || (datos.contactoComercial?.length ?? 0)>160) return 'Revisa la longitud de los campos comerciales.';
  return null;
}
function FormularioComercialPuesto({ puesto, tianguis, categorias, comerciantes, errorCatalogos, guardar, cancelar }: {
  puesto: Puesto; tianguis: Tianguis; categorias: CategoriaComercial[]; comerciantes: Comerciante[];
  errorCatalogos: boolean; guardar: (datos: DatosComerciales) => boolean; cancelar: () => void;
}) {
  const [datos, setDatos] = useState<DatosComerciales>(() => ({
    nombreComercial: puesto.nombreComercial ?? '', descripcionComercial: puesto.descripcionComercial ?? '',
    categoriaId: puesto.categoriaId ?? '', comercianteId: puesto.comercianteId ?? '',
    aperturaParticular: puesto.aperturaParticular ?? '', cierreParticular: puesto.cierreParticular ?? '',
    aceptaTarjeta: !!puesto.aceptaTarjeta, contactoComercial: puesto.contactoComercial ?? '', activo: puestoActivo(puesto)
  }));
  const [busqueda, setBusqueda] = useState('');
  const [error, setError] = useState('');
  const resultados = comerciantes.filter(c => claveCategoria(`${c.codigo} ${c.nombre}`).includes(claveCategoria(busqueda))).sort((a,b)=>a.nombre.localeCompare(b.nombre,'es'));
  const asignado = comerciantes.find(c => c.id === datos.comercianteId);
  const disponibles = categorias.filter(c => c.color.toLowerCase() !== COLOR_SIN_CATEGORIA).sort((a,b)=>a.nombre.localeCompare(b.nombre,'es'));
  function editar<K extends keyof DatosComerciales>(campo: K, valor: DatosComerciales[K]) { setDatos(d => ({ ...d, [campo]: valor })); setError(''); }
  function confirmar() {
    if (errorCatalogos) return;
    const nuevos = { ...datos, nombreComercial: datos.nombreComercial?.trim(), descripcionComercial: datos.descripcionComercial?.trim(), contactoComercial: datos.contactoComercial?.trim(), categoriaId: datos.categoriaId || undefined, comercianteId: datos.comercianteId || undefined, aperturaParticular: datos.aperturaParticular || undefined, cierreParticular: datos.cierreParticular || undefined };
    const problema = validarDatosPuesto(nuevos, categorias, comerciantes);
    if (problema) { setError(problema); return; }
    if (!guardar(nuevos)) setError('No se pudieron guardar los cambios. Comprueba que el puesto sigue disponible.');
  }
  return <form className="ficha-comercial" onSubmit={e=>{e.preventDefault(); confirmar();}}>
    <h3>Información comercial</h3>
    <label htmlFor="ficha-nombre">Nombre comercial</label><input id="ficha-nombre" maxLength={100} value={datos.nombreComercial} onChange={e=>editar('nombreComercial',e.target.value)} placeholder="Ej. Calzado Pedro"/>
    <label htmlFor="ficha-categoria">Categoría</label><select id="ficha-categoria" value={datos.categoriaId} onChange={e=>editar('categoriaId',e.target.value)}>
      <option value="">Sin categoría</option>{datos.categoriaId && !disponibles.some(c=>c.id===datos.categoriaId) && <option value={datos.categoriaId}>Categoría no disponible (revisar catálogo)</option>}
      {disponibles.map(c=><option key={c.id} value={c.id}>{c.nombre}</option>)}
    </select>
    <span className="ficha-color"><span className="catalogo-muestra" style={{backgroundColor: disponibles.find(c=>c.id===datos.categoriaId)?.color ?? COLOR_SIN_CATEGORIA}}/>{disponibles.find(c=>c.id===datos.categoriaId)?.nombre ?? 'Sin categoría'}</span>
    {!disponibles.length && <p className="nota">Crea categorías en su catálogo para poder asignarlas.</p>}
    <label htmlFor="ficha-descripcion">Descripción</label><textarea id="ficha-descripcion" rows={3} maxLength={500} value={datos.descripcionComercial} onChange={e=>editar('descripcionComercial',e.target.value)}/>
    <label>Horario particular (opcional)</label><div className="ficha-horario"><label>Apertura<input type="time" value={datos.aperturaParticular} onChange={e=>editar('aperturaParticular',e.target.value)}/></label><label>Cierre<input type="time" value={datos.cierreParticular} onChange={e=>editar('cierreParticular',e.target.value)}/></label></div>
    <p className="nota">Sin horario particular se utiliza el del tianguis ({tianguis.apertura}–{tianguis.cierre}).</p>
    <label className="ficha-check"><input type="checkbox" checked={datos.aceptaTarjeta} onChange={e=>editar('aceptaTarjeta',e.target.checked)}/> Acepta pagos con tarjeta</label>
    <label htmlFor="ficha-contacto">Contacto comercial (opcional)</label><input id="ficha-contacto" maxLength={160} value={datos.contactoComercial} onChange={e=>editar('contactoComercial',e.target.value)} placeholder="Solo datos comerciales ficticios para el piloto"/>
    <h3>Comerciante asignado</h3>
    <div className="ficha-asignado"><span>{asignado ? `${asignado.codigo} · ${asignado.nombre}` : datos.comercianteId ? 'Registro no disponible' : 'Sin comerciante asignado'}</span>{datos.comercianteId && <button type="button" onClick={()=>editar('comercianteId','')}>Retirar</button>}</div>
    <input type="search" aria-label="Buscar comerciante" placeholder="Buscar nombre, alias o código…" value={busqueda} onChange={e=>setBusqueda(e.target.value)}/>
    <div className="ficha-resultados">{resultados.map(c=><button type="button" key={c.id} aria-pressed={datos.comercianteId===c.id} onClick={()=>{editar('comercianteId',c.id);setBusqueda('');}}>{c.codigo} · {c.nombre}</button>)}{!resultados.length && <p className="nota">{comerciantes.length?'Sin coincidencias.':'Registra comerciantes en su catálogo.'}</p>}</div>
    <h3>Disponibilidad</h3><label className="ficha-check"><input type="checkbox" checked={datos.activo} onChange={e=>editar('activo',e.target.checked)}/> Puesto activo</label>
    <p className="nota">{puestoVisibleVisitante(tianguis,{...puesto,...datos}) ? 'Visible para el visitante cuando se implemente su interfaz.' : 'No visible para el visitante: tianguis en borrador o puesto inactivo.'}</p>
    {errorCatalogos && <p className="catalogo-error">No se pudo leer un catálogo. El guardado comercial está bloqueado para proteger sus asignaciones.</p>}
    {error && <p className="catalogo-error" role="alert">{error}</p>}
    <div className="ficha-acciones"><button type="button" onClick={cancelar}>Cancelar</button><button type="submit" disabled={errorCatalogos} className="ficha-guardar">Guardar cambios</button></div>
  </form>;
}

function App() {
  const inicial = useMemo(
      cargarProyecto,
      []
  );

  const [proyecto, setProyecto] =
      useState<Proyecto>(inicial);
  const [moduloAdmin, setModuloAdmin] = useState<ModuloAdmin>('mapa');
  const moduloAdminRef = useRef<ModuloAdmin>('mapa');
  const [catalogoInicial] = useState(cargarCategorias);
  const [categorias, setCategorias] = useState(catalogoInicial.datos);
  const [comerciantesInicial] = useState(cargarComerciantes);
  const [registroComerciantes, setRegistroComerciantes] = useState(comerciantesInicial.registro);
  const asignaciones = useMemo(() => moduloAdmin === 'comerciantes' ? asignacionesComerciales(proyecto) : [], [proyecto, moduloAdmin]);
  const [modoColor, setModoColor] = useState<ModoColorPuestos>('categorias');
  const historialRef = useRef<{ anteriores: Proyecto[]; siguientes: Proyecto[] }>({
    anteriores: [], siguientes: []
  });
  const grupoRef = useRef<{ inicio: Proyecto; tipo: 'division' | 'slider' } | null>(null);
  const [historial, setHistorial] = useState({ deshacer: 0, rehacer: 0 });
  const [filtroDia, setFiltroDia] = useState<FiltroDia>('todos');
  const [mostrarOtros, setMostrarOtros] = useState(true);
  const [selectorAbierto, setSelectorAbierto] = useState(false);
  const [busquedaTianguis, setBusquedaTianguis] = useState('');
  const selectorTianguisRef = useRef<HTMLDivElement>(null);
  const botonSelectorRef = useRef<HTMLButtonElement>(null);
  const buscadorTianguisRef = useRef<HTMLInputElement>(null);
  const [creandoTianguis, setCreandoTianguis] = useState(false);
  const [ejeSeleccionado, setEjeSeleccionado] = useState<string>(EJE_INICIAL);
  const [mostrarEjes, setMostrarEjes] = useState(true);
  const ejeSeleccionadoRef = useRef(EJE_INICIAL);
  const ejeEdicionRef = useRef<string | null>(null);
  const [nombreEje, setNombreEje] = useState('');

  const [cuadraId, setCuadraId] =
      useState<string | null>(
          inicial.cuadras[0]?.id ?? null
      );

  // Sustituye la selección individual anterior.
  const [seleccionados, setSeleccionados] =
      useState<string[]>([]);

  // Útil para móviles sin teclado físico.
  const [seleccionMultiple, setSeleccionMultiple] =
      useState(false);

  const [menuContextual, setMenuContextual] =
      useState<MenuContextual | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [fichaPuestoId, setFichaPuestoId] = useState<string | null>(null);
  const [focoComerciante, setFocoComerciante] = useState(false);
  const fichaDialogRef = useRef<HTMLDialogElement>(null);
  const ignorarClickContextualRef = useRef(0);

  const [listo, setListo] =
      useState(false);

  const [mensaje, setMensaje] = useState(
      'Dibuja un perímetro o selecciona una cuadra.'
  );

  // Dibujo
  const [modo, setModo] =
      useState<ModoDibujo>('ninguno');

  const [vertices, setVertices] =
      useState<Coordenada[]>([]);

  const [
    perimetroPendiente,
    setPerimetroPendiente
  ] = useState<Coordenada[] | null>(null);

  // Formulario
  const [
    formularioAbierto,
    setFormularioAbierto
  ] = useState(false);

  const [form, setForm] = useState({
    nombre: '',
    descripcion: '',
    dias: ['Domingo'],
    apertura: '07:00',
    cierre: '16:00'
  });

  // Cámara
  const [pitch, setPitch] = useState(40);
  const [bearing, setBearing] = useState(-20);
  const [zoom, setZoom] = useState(17);

  // Calles
  const anchoCalle = proyecto.anchoVisual ?? 1.75;

  const [
    zoomProporcional,
    setZoomProporcional
  ] = useState(true);

  // Referencias
  const contenedorRef =
      useRef<HTMLDivElement>(null);

  const mapaRef =
      useRef<MapLibreMap | null>(null);

  const modoRef =
      useRef<ModoDibujo>('ninguno');

  const verticesRef =
      useRef<Coordenada[]>([]);

  const primerPuntoRef =
      useRef<Coordenada | null>(null);

  const cuadraIrregularRef = useRef<string | null>(null);

  const originalesRef =
      useRef<Record<string, unknown>>({});

  const marcadoresRef =
      useRef<Marker[]>([]);

  const pinRef =
      useRef<Marker | null>(null);

  const arrastreRef =
      useRef<Arrastre | null>(null);
  const arrastreIrregularRef = useRef<ArrastreIrregular | null>(null);

  const ignorarClickRef =
      useRef(false);

  // Referencias para los eventos de MapLibre.
  const proyectoRef = useRef(proyecto);
  const anchoRef = useRef(anchoCalle);

  const seleccionarRef =
      useRef<
          (
              id: string,
              cid: string,
              aditivo: boolean
          ) => void
      >(() => {});

  const seleccionMultipleRef =
      useRef(seleccionMultiple);

  const seleccionActualRef = useRef({ cuadraId, seleccionados });

  useEffect(() => {
    seleccionActualRef.current = { cuadraId, seleccionados };
  }, [cuadraId, seleccionados]);

  useEffect(() => {
    anchoRef.current = anchoCalle;
    seleccionMultipleRef.current = seleccionMultiple;

  }, [anchoCalle, seleccionMultiple]);

  const todasIniciales = distribuciones(inicial);
  const numeroTianguisRef = useRef(Math.max(0, ...todasIniciales.map(d => Number(d.tianguis.id.slice(1)) || 0)));
  const cuadrasIniciales = inicial.tianguis ? todasIniciales.flatMap(d => d.cuadras) : [...inicial.cuadras, ...todasIniciales.flatMap(d => d.cuadras)];
  const numeroCuadraRef = useRef(
      Math.max(
          0,
          ...cuadrasIniciales.map(
              c => Number(c.id.slice(1)) || 0
          )
      )
  );


  const ejes = ejesDe(proyecto.tianguis);
  const ejeActivo = ejes.find(e => e.id === ejeSeleccionado) ?? ejes[0];
  const referencias = useMemo(()=>referenciasCuadras(proyecto.tianguis, proyecto.cuadras),[proyecto.tianguis,proyecto.cuadras]);
  const codigosPuestos = useMemo(()=>referenciasPuestos(proyecto.tianguis,proyecto.cuadras,anchoCalle,referencias),[proyecto.tianguis,proyecto.cuadras,anchoCalle,referencias]);
  const referenciaPuesto = (id: string) => codigosPuestos.get(id) ?? 'sin referencia';
  const referenciaCuadra = (c: Cuadra) => referencias.get(c.id)?.codigo ?? c.id;
  const referenciaPuestoCorta = (id: string) => {
    const completa = referenciaPuesto(id);
    const prefijo = `${codigoTianguis(proyecto.tianguis)}-`;
    return completa.startsWith(prefijo) ? completa.slice(prefijo.length) : completa;
  };
  const cuadraFicha = fichaPuestoId ? proyecto.cuadras.find(c => c.puestos.some(p => p.id === fichaPuestoId)) : undefined;
  const puestoFicha = cuadraFicha?.puestos.find(p => p.id === fichaPuestoId);
  const ejeFicha = cuadraFicha ? ejes.find(e => e.id === (cuadraFicha.ejeId ?? EJE_INICIAL)) : undefined;
  useEffect(() => {
    if (!fichaPuestoId) return;
    if (!puestoFicha) { setFichaPuestoId(null); return; }
    const dialogo = fichaDialogRef.current;
    if (dialogo && !dialogo.open) {
      dialogo.showModal();
      if (focoComerciante) dialogo.querySelector<HTMLInputElement>('input[aria-label="Buscar comerciante"]')?.focus();
    }
  }, [fichaPuestoId, puestoFicha, focoComerciante]);
  useEffect(() => {
    ejeSeleccionadoRef.current = ejeActivo?.id ?? EJE_INICIAL;
    if (ejeActivo && ejeSeleccionado !== ejeActivo.id) setEjeSeleccionado(ejeActivo.id);
  }, [ejeActivo?.id, ejeSeleccionado]);
  const todosTianguis = distribuciones(proyecto);
  const visibles = todosTianguis.filter(d => coincideDia(d.tianguis, filtroDia));
  const bloquearCambio = !listo || modo !== 'ninguno' || formularioAbierto;
  const normalizarBusqueda = (valor: string) => valor.normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es').trim();
  const consultaTianguis = normalizarBusqueda(busquedaTianguis);
  const resultadosTianguis = visibles.filter(({ tianguis: t }) =>
      normalizarBusqueda(`${t.nombre} ${t.dias.join(' ')} ${t.id}`).includes(consultaTianguis))
      .sort((a, b) => a.tianguis.nombre.localeCompare(b.tianguis.nombre, 'es') ||
          a.tianguis.id.localeCompare(b.tianguis.id, 'es', { numeric: true }));

  function cerrarSelectorTianguis(devolverFoco = false) {
    setSelectorAbierto(false);
    setBusquedaTianguis('');
    if (devolverFoco) botonSelectorRef.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!selectorAbierto) return;
    buscadorTianguisRef.current?.focus({ preventScroll: true });
    const fuera = (e: PointerEvent) => {
      if (!selectorTianguisRef.current?.contains(e.target as Node)) {
        setSelectorAbierto(false);
        setBusquedaTianguis('');
      }
    };
    document.addEventListener('pointerdown', fuera);
    return () => document.removeEventListener('pointerdown', fuera);
  }, [selectorAbierto]);

  useEffect(() => {
    if (bloquearCambio || menuContextual) {
      setSelectorAbierto(false);
      setBusquedaTianguis('');
    }
  }, [bloquearCambio, menuContextual]);

  const cuadraActual =
      proyecto.cuadras.find(
          c => c.id === cuadraId
      ) ?? null;

  const puestosElegidos =
      cuadraActual?.puestos.filter(
          p => seleccionados.includes(p.id)
      ) ?? [];

  const comprobacion = cuadraActual
      ? validarFusion(
          cuadraActual,
          seleccionados
      )
      : {
        valido: false,
        razon: '',
        partes: [] as Parte[]
      };


  // ------------------------------------------------
  // SELECCIÓN CON CTRL / COMMAND
  // ------------------------------------------------

  useEffect(() => {
    seleccionarRef.current = (
        id,
        cid,
        aditivo
    ) => {
      if (!proyectoRef.current.cuadras.some(c => c.id === cid && c.puestos.some(p => p.id === id))) return;
      const mismaCuadra = cid === cuadraId;

      setCuadraId(cid);

      setSeleccionados(prev => {
        // Clic normal: reemplazar selección.
        if (!aditivo || !mismaCuadra) {
          return [id];
        }

        // Ctrl/Cmd + clic: alternar el puesto.
        if (prev.includes(id)) {
          return prev.filter(x => x !== id);
        }

        return [...prev, id];
      });
    };

  }, [cuadraId]);

  // ------------------------------------------------
  // MENÚ CONTEXTUAL: CIERRE Y POSICIÓN
  // ------------------------------------------------

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!menuContextual || !el) return;
    const margen = 8;
    el.style.left = `${Math.max(margen, Math.min(menuContextual.x,
        window.innerWidth - el.offsetWidth - margen))}px`;
    el.style.top = `${Math.max(margen, Math.min(menuContextual.y,
        window.innerHeight - el.offsetHeight - margen))}px`;
    el.focus({ preventScroll: true });
  }, [menuContextual]);

  useEffect(() => {
    if (!menuContextual) return;
    const fuera = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) {
        setMenuContextual(null);
      }
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuContextual(null);
    };
    const cerrar = () => setMenuContextual(null);
    document.addEventListener('pointerdown', fuera);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', cerrar);
    return () => {
      document.removeEventListener('pointerdown', fuera);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', cerrar);
    };
  }, [menuContextual]);

  useEffect(() => {
    if (modo !== 'ninguno' || formularioAbierto) setMenuContextual(null);
  }, [modo, formularioAbierto]);

  function abrirMenuTianguis(ids: string[], x: number, y: number) {
    if (modoRef.current !== 'ninguno' || arrastreRef.current || arrastreIrregularRef.current?.destino || grupoRef.current) return false;
    const existentes = new Set(distribuciones(proyectoRef.current).map(d => d.tianguis.id));
    const tianguisIds = [...new Set(ids)].filter(id => existentes.has(id));
    if (!tianguisIds.length) return false;
    setMenuContextual({ x, y, cuadraId: '', puestoId: null, carriles: [], tianguisIds });
    return true;
  }

  function abrirMenuContextual(menu: MenuContextual) {
    if (modoRef.current !== 'ninguno' || arrastreRef.current || arrastreIrregularRef.current?.destino) return;
    const c = proyectoRef.current.cuadras.find(x => x.id === menu.cuadraId);
    if (!c) return;
    const actuales = seleccionActualRef.current;
    setCuadraId(c.id);
    if (menu.puestoId) {
      // Clic derecho en un puesto seleccionado conserva la selección múltiple.
      if (actuales.cuadraId !== c.id || !actuales.seleccionados.includes(menu.puestoId)) {
        setSeleccionados([menu.puestoId]);
      }
    } else {
      setSeleccionados([]);
    }
    setMenuContextual(menu);
  }

  // ------------------------------------------------
  // ACTUALIZAR CUADRA
  // ------------------------------------------------

  // Todas las ediciones pasan por aquí. Las instantáneas son inmutables;
  // no se ejecutan efectos secundarios dentro de actualizadores de React.
  function publicarProyecto(nuevo: Proyecto) {
    const cambioActivo = proyectoRef.current.tianguis?.id !== nuevo.tianguis?.id;
    proyectoRef.current = nuevo;
    anchoRef.current = nuevo.anchoVisual ?? 1.75;
    if (cambioActivo) {
      const eje = ejesDe(nuevo.tianguis)[0]?.id ?? EJE_INICIAL;
      ejeSeleccionadoRef.current = eje; setEjeSeleccionado(eje);
      const cid = nuevo.cuadras[0]?.id ?? null;
      seleccionActualRef.current = { cuadraId: cid, seleccionados: [] };
      setCuadraId(cid);
      setSeleccionados([]);
      setMenuContextual(null);
    }
    setProyecto(nuevo);
  }

  function puedeCambiarActivo() {
    return listo && modoRef.current === 'ninguno' && !formularioAbierto &&
        !arrastreRef.current && !arrastreIrregularRef.current && !grupoRef.current;
  }

  function encuadrarTianguis(lista: Tianguis[]) {
    const puntos = lista.flatMap(t => t.vertices);
    if (!puntos.length) return;
    const b = turf.bbox(turf.featureCollection(puntos.map(p => turf.point(p))));
    mapaRef.current?.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 80, maxZoom: 17.5 });
  }

  function elegirTianguis(id: string | null) {
    if (!puedeCambiarActivo()) return;
    const actual = proyectoRef.current;
    if ((actual.tianguis?.id ?? null) === id) return;
    const nuevo = activarDistribucion(actual, id);
    publicarProyecto(nuevo); // Navegación: no modifica el historial.
    if (nuevo.tianguis) encuadrarTianguis([nuevo.tianguis]);
    setMensaje(nuevo.tianguis ? `Editando «${nuevo.tianguis.nombre}».` : 'Ningún tianguis activo.');
  }

  function cambiarFiltroDia(dia: FiltroDia) {
    if (!puedeCambiarActivo()) return;
    setFiltroDia(dia);
    const actual = proyectoRef.current;
    const disponibles = distribuciones(actual).filter(d => coincideDia(d.tianguis, dia));
    if (!actual.tianguis || !coincideDia(actual.tianguis, dia)) {
      const nuevo = activarDistribucion(actual, disponibles[0]?.tianguis.id ?? null);
      publicarProyecto(nuevo);
    }
    if (disponibles.length) encuadrarTianguis(disponibles.map(d => d.tianguis));
    setMensaje(disponibles.length ? `${disponibles.length} tianguis para ${dia === 'todos' ? 'todos los días' : dia}.` : 'No hay tianguis en este día.');
  }

  function refrescarHistorial() {
    setHistorial({
      deshacer: historialRef.current.anteriores.length,
      rehacer: historialRef.current.siguientes.length
    });
  }

  function registrarAnterior(anterior: Proyecto) {
    const h = historialRef.current;
    h.anteriores = [...h.anteriores, anterior].slice(-MAX_HISTORIAL);
    h.siguientes = [];
    refrescarHistorial();
  }

  function comenzarGrupo(tipo: 'division' | 'slider') {
    if (grupoRef.current) finalizarGrupo();
    grupoRef.current = { inicio: proyectoRef.current, tipo };
  }

  function finalizarGrupo(tipo?: 'division' | 'slider') {
    const grupo = grupoRef.current;
    if (!grupo || (tipo && grupo.tipo !== tipo)) return;
    grupoRef.current = null;
    if (JSON.stringify(grupo.inicio) !== JSON.stringify(proyectoRef.current)) {
      registrarAnterior(grupo.inicio);
    }
  }

  function cambiarProyecto(editar: (p: Proyecto) => Proyecto, validarGeometria = true) {
    const anterior = proyectoRef.current;
    const nuevo = editar(anterior);
    if (nuevo === anterior || JSON.stringify(nuevo) === JSON.stringify(anterior)) return false;
    const conflicto = validarGeometria ? conflictoIrregular(nuevo, nuevo.anchoVisual ?? 1.75) : null;
    if (conflicto) {
      setMensaje(conflicto);
      return false;
    }
    if (!grupoRef.current) registrarAnterior(anterior);
    publicarProyecto(nuevo);
    return true;
  }

  function catalogoReferenciado(campo: 'categoriaId' | 'comercianteId', id: string) {
    const h = historialRef.current;
    return catalogoEnUso([proyectoRef.current, ...h.anteriores, ...h.siguientes], campo, id);
  }
  function guardarDatosPuesto(cid: string, pid: string, datos: DatosComerciales) {
    const actual = proyectoRef.current.cuadras.find(c=>c.id===cid)?.puestos.find(p=>p.id===pid);
    if (!actual) return false;
    const nuevo = {...actual,...datos};
    const aplicado = cambiarProyecto(p=>({...p, cuadras:p.cuadras.map(c=>c.id===cid?{...c,puestos:c.puestos.map(q=>q.id===pid?nuevo:q)}:c)}), false);
    if (aplicado || JSON.stringify(actual)===JSON.stringify(nuevo)) { setMensaje('Ficha del puesto guardada.'); return true; }
    return false;
  }
  function alternarPuesto(cid: string, pid: string) {
    const p = proyectoRef.current.cuadras.find(c=>c.id===cid)?.puestos.find(q=>q.id===pid);
    if (!p) return;
    const activo = !puestoActivo(p);
    if (cambiarProyecto(pr=>({...pr,cuadras:pr.cuadras.map(c=>c.id===cid?{...c,puestos:c.puestos.map(q=>q.id===pid?{...q,activo}:q)}:c)}),false)) {
      setMensaje(activo?'Puesto activado.':'Puesto desactivado. Se conserva su información y ubicación.');
    }
    setMenuContextual(null);
  }
  function actualizarCuadra(id: string, editar: (c: Cuadra) => Cuadra) {
    return cambiarProyecto(p => ({
      ...p,
      cuadras: p.cuadras.map(c => c.id === id ? editar(c) : c)
    }));
  }

  function editarVerticesIrregular(cid: string, pid: string, verticesNuevos: Coordenada[], mensajeExito: string) {
    const actual = proyectoRef.current.cuadras.find(c => c.id === cid)?.puestos.find(p => p.id === pid);
    if (actual?.carril !== 'Irregular' || !actual.vertices) return false;
    const error = validarVerticesIrregulares(verticesNuevos);
    if (error) { setMensaje(error); return false; }
    const aplicado = actualizarCuadra(cid, c => ({ ...c,
      puestos: c.puestos.map(p => p.id === pid ? { ...p, vertices: verticesNuevos } : p)
    }));
    if (aplicado) setMensaje(mensajeExito);
    return aplicado;
  }

  function aplicarEdicionVertice(menu: MenuContextual, accion: 'insertar' | 'quitar') {
    setMenuContextual(null);
    if (!menu.puestoId) return;
    const puesto = proyectoRef.current.cuadras.find(c => c.id === menu.cuadraId)
        ?.puestos.find(p => p.id === menu.puestoId && p.carril === 'Irregular');
    if (!puesto?.vertices) return;
    const nuevos = accion === 'quitar' && menu.vertice !== undefined
        ? quitarVerticeIrregular(puesto.vertices, menu.vertice)
        : accion === 'insertar' && menu.insercion
            ? insertarVerticeIrregular(puesto.vertices, menu.insercion.lado, menu.insercion.punto)
            : null;
    if (!nuevos) {
      setMensaje('El puesto debe conservar al menos tres vértices válidos.');
      return;
    }
    editarVerticesIrregular(menu.cuadraId, puesto.id, nuevos,
        accion === 'quitar' ? 'Vértice eliminado. Puedes deshacer el cambio.'
            : 'Vértice agregado. Arrástralo para modificar la forma.');
  }

  function navegarHistorial(direccion: 'deshacer' | 'rehacer') {
    if (modoRef.current !== 'ninguno' || formularioAbierto || arrastreRef.current || arrastreIrregularRef.current || grupoRef.current) return;
    const h = historialRef.current;
    const origen = direccion === 'deshacer' ? h.anteriores : h.siguientes;
    const destino = direccion === 'deshacer' ? h.siguientes : h.anteriores;
    const nuevo = origen.pop();
    if (!nuevo) return;
    destino.push(proyectoRef.current);
    const cambioActivo = proyectoRef.current.tianguis?.id !== nuevo.tianguis?.id;
    publicarProyecto(nuevo);
    // Una operación de otro tianguis puede ser la última del historial global.
    // Revela el tianguis recuperado si el filtro actual lo ocultaría.
    setFiltroDia(dia => nuevo.tianguis && !coincideDia(nuevo.tianguis, dia) ? 'todos' : dia);
    if (cambioActivo && nuevo.tianguis) encuadrarTianguis([nuevo.tianguis]);
    setMenuContextual(null);
    setSeleccionados([]);
    setCuadraId(id => nuevo.cuadras.some(c => c.id === id) ? id : nuevo.cuadras[0]?.id ?? null);
    refrescarHistorial();
    setMensaje(direccion === 'deshacer' ? 'Último cambio deshecho.' : 'Cambio rehecho.');
  }

  useEffect(() => {
    function teclado(e: KeyboardEvent) {
      if (moduloAdminRef.current !== 'mapa' || !(e.ctrlKey || e.metaKey) || e.altKey || e.repeat || fichaDialogRef.current?.open) return;
      const objetivo = e.target;
      if (objetivo instanceof HTMLElement && (
          objetivo.isContentEditable || objetivo.closest('[contenteditable="true"], textarea, select') ||
          (objetivo instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button'].includes(objetivo.type))
      )) return;
      if (modoRef.current !== 'ninguno' || formularioAbierto || arrastreRef.current || arrastreIrregularRef.current || grupoRef.current) return;
      const tecla = e.key.toLowerCase();
      if (tecla !== 'z' && tecla !== 'y') return;
      e.preventDefault();
      navegarHistorial(tecla === 'y' || e.shiftKey ? 'rehacer' : 'deshacer');
    }
    const terminarSlider = () => finalizarGrupo('slider');
    window.addEventListener('keydown', teclado);
    window.addEventListener('pointerup', terminarSlider);
    window.addEventListener('pointercancel', terminarSlider);
    window.addEventListener('blur', terminarSlider);
    return () => {
      window.removeEventListener('keydown', teclado);
      window.removeEventListener('pointerup', terminarSlider);
      window.removeEventListener('pointercancel', terminarSlider);
      window.removeEventListener('blur', terminarSlider);
    };
  }, [formularioAbierto]);

  // ------------------------------------------------
  // GUARDADO AUTOMÁTICO
  // ------------------------------------------------

  useEffect(() => {
    try {
      localStorage.setItem(
          ALMACEN,
          JSON.stringify(proyecto)
      );

    } catch (e) {
      console.warn(
          'No se pudo guardar:',
          e
      );
    }
  }, [proyecto]);

  // ------------------------------------------------
  // REDIMENSIONAR DIVISIONES
  // ------------------------------------------------

  function moverDivision(
      div: Arrastre,
      lngLat: Coordenada
  ) {
    const c =
        proyectoRef.current.cuadras.find(
            x => x.id === div.cuadraId
        );

    if (!c) return;

    const g = obtenerGuias(
        c,
        anchoRef.current
    );

    const proyeccion = proyeccionCarril(c, g, div.carril);
    if (proyeccion.largo < 0.001) return;
    const f = Math.max(0, Math.min(1, proyeccion.fraccion(lngLat)));

    actualizarCuadra(
        div.cuadraId,
        actual => {
          const a = actual.puestos.find(
              p => p.id === div.anteriorId
          );

          const b = actual.puestos.find(
              p => p.id === div.siguienteId
          );

          // Para editar las divisiones internas
          // de un fusionado, primero se separa.
          if (
              !a ||
              !b ||
              a.partes ||
              b.partes ||
              a.carril !== b.carril ||
              Math.abs(a.hasta - b.desde) > TOL
          ) {
            return actual;
          }

          const min = minimo(actual, obtenerGuias(actual, anchoRef.current), div.carril);

          if (
              a.desde + min >
              b.hasta - min
          ) {
            return actual;
          }

          const limite = Math.max(
              a.desde + min,
              Math.min(
                  b.hasta - min,
                  f
              )
          );

          if (
              Math.abs(limite - a.hasta) < TOL
          ) {
            return actual;
          }

          const nuevos = actual.puestos.map(
              p => {
                if (p.id === a.id) {
                  return {
                    ...p,
                    hasta: limite
                  };
                }

                if (p.id === b.id) {
                  return {
                    ...p,
                    desde: limite
                  };
                }

                return p;
              }
          );

          return comprobarSolapes(nuevos)
              ? actual
              : {
                ...actual,
                puestos: nuevos
              };
        }
    );
  }

  // ------------------------------------------------
  // INICIALIZAR MAPLIBRE
  // ------------------------------------------------

  useEffect(() => {
    if (!contenedorRef.current) return;

    const mapa = new MapLibreMap({
      container: contenedorRef.current,

      style:
          'https://tiles.openfreemap.org/styles/liberty',

      center: [
        -103.3333,
        20.7047
      ],

      zoom: 17,
      pitch: 40,
      bearing: -20,
      maxPitch: 60
    });

    mapaRef.current = mapa;

    mapa.addControl(
        new NavigationControl(),
        'top-right'
    );

    mapa.doubleClickZoom.disable();

    const observer = new ResizeObserver(
        () => mapa.resize()
    );

    observer.observe(
        contenedorRef.current
    );

    mapa.on('zoomend', () => {
      setZoom(
          Number(mapa.getZoom().toFixed(2))
      );
    });

    // El punto de MapLibre usa coordenadas relativas al contenedor del mapa.
    function menuEnPunto(x: number, y: number, clientX: number, clientY: number) {
      if (modoRef.current === 'eje') {
        setMenuContextual({x:clientX,y:clientY,cuadraId:'',puestoId:null,carriles:[],ejeId:ejeEdicionRef.current ?? undefined,verticeEje:true});
        return true;
      }
      if (modoRef.current === 'editar-eje') {
        const v = verticesRef.current;
        let mejor: (NonNullable<ReturnType<typeof proyectarSobreSegmento>> & {lado:number}) | null = null;
        for (let i=0;i<v.length-1;i++) {
          const q=proyectarSobreSegmento({x,y},mapa.project(v[i]),mapa.project(v[i+1]));
          if(q && (!mejor || q.distancia<mejor.distancia)) mejor={...q,lado:i};
        }
        if (!mejor || mejor.distancia>TOL_BORDE_PX || mejor.distanciaExtremos<MIN_DISTANCIA_VERTICE_PX) return false;
        const p=mapa.unproject([mejor.x,mejor.y]);
        setMenuContextual({x:clientX,y:clientY,cuadraId:'',puestoId:null,carriles:[],ejeId:ejeEdicionRef.current ?? undefined,verticeEje:true,insercion:{lado:mejor.lado,punto:[p.lng,p.lat]}});
        return true;
      }
      if (modoRef.current === 'editar-perimetro') {
        const borde = buscarBordeIrregular(verticesRef.current, { x, y }, v => mapa.project(v));
        if (!borde) return false;
        const p = mapa.unproject([borde.x, borde.y]);
        setMenuContextual({ x: clientX, y: clientY, cuadraId: '', puestoId: null, carriles: [],
          perimetro: true, insercion: { lado: borde.lado, punto: [p.lng, p.lat] } });
        return true;
      }
      if (modoRef.current !== 'ninguno' || arrastreRef.current || arrastreIrregularRef.current?.destino ||
          !mapa.getLayer('puestos-relleno') || !mapa.getLayer('carriles-hitbox') ||
          !mapa.getLayer('cuadras-hitbox')) {
        return false;
      }
      const encontrados = mapa.queryRenderedFeatures([x, y], {
        layers: ['puestos-relleno', 'carriles-hitbox', 'cuadras-hitbox']
      });
      let puesto = encontrados.find(f => f.layer.id === 'puestos-relleno');
      // Facilita acertar al borde desde fuera del polígono seleccionado.
      if (!puesto && mapa.getLayer('puestos-borde')) {
        const sel = seleccionActualRef.current;
        if (sel.seleccionados.length === 1) {
          puesto = mapa.queryRenderedFeatures([[x - TOL_BORDE_PX, y - TOL_BORDE_PX],
            [x + TOL_BORDE_PX, y + TOL_BORDE_PX]], { layers: ['puestos-borde'] })
              .find(f => f.properties?.id === sel.seleccionados[0] &&
                  f.properties?.cuadraId === sel.cuadraId && f.properties?.carril === 'Irregular');
        }
      }
      if (puesto) {
        const props = puesto.properties;
        const c = proyectoRef.current.cuadras.find(a => a.id === props?.cuadraId);
        const p = c?.puestos.find(a => a.id === props?.id);
        if (c && p) {
          const borde = p.carril === 'Irregular' && p.vertices
              ? buscarBordeIrregular(p.vertices, { x, y }, v => mapa.project(v)) : null;
          const punto = borde ? mapa.unproject([borde.x, borde.y]) : null;
          abrirMenuContextual({
            x: clientX, y: clientY, cuadraId: c.id, puestoId: p.id,
            insercion: borde && punto ? { lado: borde.lado, punto: [punto.lng, punto.lat] } : undefined,
            carriles: [...new Set(piezas(p).map(a => a.carril))]
                .filter(a => carrilesDe(c).includes(a))
          });
          return true;
        }
      }
      if (mapa.getLayer('ejes-hitbox')) {
        const eje = mapa.queryRenderedFeatures([x,y], {layers:['ejes-hitbox']})[0]?.properties?.ejeId;
        if (typeof eje === 'string' && ejesDe(proyectoRef.current.tianguis).some(a=>a.id===eje)) {
          setEjeSeleccionado(eje); ejeSeleccionadoRef.current=eje;
          setMenuContextual({x:clientX,y:clientY,cuadraId:'',puestoId:null,carriles:[],ejeId:eje});
          return true;
        }
      }
      const area = encontrados.find(f => f.layer.id === 'carriles-hitbox');
      const c = proyectoRef.current.cuadras.find(a => a.id === area?.properties?.cuadraId);
      const carril = area?.properties?.carril as CarrilBase | undefined;
      if (c && carril && carrilesDe(c).includes(carril)) {
        abrirMenuContextual({
          x: clientX, y: clientY, cuadraId: c.id, puestoId: null, carriles: [carril]
        });
        return true;
      }
      const areaCuadra = encontrados.find(f => f.layer.id === 'cuadras-hitbox');
      const cuadra = proyectoRef.current.cuadras.find(a => a.id === areaCuadra?.properties?.cuadraId);
      if (cuadra) {
        abrirMenuContextual({ x: clientX, y: clientY, cuadraId: cuadra.id, puestoId: null, carriles: [] });
        return true;
      }
      // Los puestos y cuadras activos tienen prioridad. Fuera de ellos,
      // reunir todos los tianguis visibles bajo el punto (incluidos coincidentes).
      const capasTianguis = ['mancha-relleno', 'mancha-contorno', 'mancha-contorno-borrador',
        'referencia-mancha-relleno', 'referencia-mancha-borde', 'referencia-mancha-borde-borrador', 'referencia-centros-puntos']
          .filter(id => mapa.getLayer(id));
      if (!capasTianguis.length) return false;
      const mercados = mapa.queryRenderedFeatures([x, y], { layers: capasTianguis });
      const ids = mercados.map(f => f.properties?.tianguisId)
          .filter((id): id is string => typeof id === 'string');
      return abrirMenuTianguis(ids, clientX, clientY);
    }

    mapa.on('contextmenu', e => {
      e.originalEvent.preventDefault();
      if (Date.now() < ignorarClickContextualRef.current) return;
      const abierto = menuEnPunto(e.point.x, e.point.y,
          e.originalEvent.clientX, e.originalEvent.clientY);
      if (abierto) {
        e.preventDefault();
        // Algunos navegadores táctiles emiten contextmenu por sí mismos.
        // Evita que el temporizador o el clic posterior repitan la acción.
        if (toque) {
          pulsacionAbierta = true;
          cancelarPulsacion();
          ignorarClickContextualRef.current = Date.now() + 1000;
        }
      }
    });

    // Pulsación prolongada táctil. Se cancela si se desplaza el dedo,
    // se inicia un arrastre o se utiliza más de un dedo.
    const superficie = mapa.getCanvasContainer();
    let temporizador: number | undefined;
    let toque: { x: number; y: number } | null = null;
    let pulsacionAbierta = false;
    function cancelarPulsacion() {
      if (temporizador !== undefined) window.clearTimeout(temporizador);
      temporizador = undefined;
      toque = null;
    }
    function iniciarPulsacion(e: TouchEvent) {
      cancelarPulsacion();
      if (e.touches.length !== 1 || e.target !== mapa.getCanvas()) return;
      pulsacionAbierta = false;
      toque = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      temporizador = window.setTimeout(() => {
        if (!toque || arrastreRef.current) return;
        const rect = mapa.getCanvas().getBoundingClientRect();
        pulsacionAbierta = menuEnPunto(toque.x - rect.left, toque.y - rect.top,
            toque.x, toque.y);
        if (pulsacionAbierta) {
          ignorarClickContextualRef.current = Date.now() + 1000;
        }
      }, TIEMPO_PULSACION);
    }
    function moverPulsacion(e: TouchEvent) {
      if (!toque) return;
      if (e.touches.length !== 1 || Math.hypot(
          e.touches[0].clientX - toque.x, e.touches[0].clientY - toque.y
      ) > TOL_PULSACION) cancelarPulsacion();
    }
    function finalizarPulsacion() {
      if (pulsacionAbierta) {
        ignorarClickContextualRef.current = Date.now() + 500;
        pulsacionAbierta = false;
      }
      cancelarPulsacion();
    }
    function evitarClickPosterior(e: MouseEvent) {
      if (Date.now() < ignorarClickContextualRef.current) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }
    superficie.addEventListener('touchstart', iniciarPulsacion, { passive: true });
    superficie.addEventListener('touchmove', moverPulsacion, { passive: true });
    superficie.addEventListener('touchend', finalizarPulsacion);
    superficie.addEventListener('touchcancel', finalizarPulsacion);
    superficie.addEventListener('click', evitarClickPosterior, true);
    mapa.on('movestart', () => {
      cancelarPulsacion();
      setMenuContextual(null);
    });

    mapa.on('load', () => {
      const originales:
          Record<string, unknown> = {};

      for (
          const id of Object.keys(ANCHOS_Z17)
          ) {
        if (
            mapa.getLayer(id)?.type !== 'line'
        ) {
          continue;
        }

        const v = mapa.getPaintProperty(
            id,
            'line-width'
        );

        if (v !== undefined) {
          originales[id] = v;
        }
      }

      originalesRef.current = originales;

      // ---------------------------------------
      // FUENTES GEOJSON
      // ---------------------------------------

      for (
          const id of [
        'mancha',
        'referencia-mancha',
        'referencia-puestos',
        'referencia-centros',
        'borrador',
        'borrador-puntos',
        'guias',
        'ejes',
        'ejes-extremos',
        'cuadras-hitbox',
        'carriles-hitbox',
        'puestos',
        'irregular-arrastre',
        'divisiones'
      ]
          ) {
        mapa.addSource(id, {
          type: 'geojson',
          data: turf.featureCollection([])
        });
      }

      // ---------------------------------------
      // MANCHA DEL TIANGUIS
      // ---------------------------------------

      // Capas de referencia separadas: no participan en la edición geométrica.
      // Su menú contextual solo ofrece acciones sobre el tianguis como entidad.
      // Tramas transparentes de 8 px: misma tonalidad que el contorno.
      function agregarTrama(id: string, rgb: [number, number, number]) {
        const data = new Uint8Array(8 * 8 * 4);
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
          const i = (y * 8 + x) * 4;
          data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2];
          data[i + 3] = y === 0 ? 125 : 0;
        }
        mapa.addImage(id, { width: 8, height: 8, data });
      }
      agregarTrama('trama-borrador-verde', [22, 135, 107]);
      agregarTrama('trama-borrador-gris', [100, 116, 139]);
      const tramaInactiva = new Uint8Array(8 * 8 * 4);
      for (let y=0;y<8;y++) for(let x=0;x<8;x++) {
        const i=(y*8+x)*4; tramaInactiva[i]=71; tramaInactiva[i+1]=85; tramaInactiva[i+2]=105;
        tramaInactiva[i+3]=(x+y)%8<2?185:0;
      }
      mapa.addImage('trama-puesto-inactivo',{width:8,height:8,data:tramaInactiva});
      mapa.addLayer({ id: 'referencia-mancha-relleno', type: 'fill', source: 'referencia-mancha',
        paint: { 'fill-color': '#64748B', 'fill-opacity': 0.13 } });
      mapa.addLayer({ id: 'referencia-mancha-trama', type: 'fill', source: 'referencia-mancha',
        filter: ['==', ['get', 'estado'], 'borrador'],
        paint: { 'fill-pattern': 'trama-borrador-gris', 'fill-opacity': 0.7 } });
      mapa.addLayer({ id: 'referencia-mancha-borde', type: 'line', source: 'referencia-mancha',
        filter: ['==', ['get', 'estado'], 'publicado'],
        paint: { 'line-color': '#64748B', 'line-width': 2, 'line-opacity': 0.8 } });
      mapa.addLayer({ id: 'referencia-mancha-borde-borrador', type: 'line', source: 'referencia-mancha',
        filter: ['==', ['get', 'estado'], 'borrador'],
        paint: { 'line-color': '#64748B', 'line-width': 2, 'line-dasharray': [3, 2], 'line-opacity': 0.8 } });
      mapa.addLayer({ id: 'referencia-puestos-relleno', type: 'fill', source: 'referencia-puestos',
        paint: { 'fill-color': '#64748B', 'fill-opacity': 0.16 } });
      mapa.addLayer({ id: 'referencia-puestos-borde', type: 'line', source: 'referencia-puestos',
        paint: { 'line-color': '#64748B', 'line-width': 1, 'line-opacity': 0.45 } });

      mapa.addLayer({
        id: 'mancha-relleno',
        type: 'fill',
        source: 'mancha',

        paint: {
          'fill-color': '#61BB99',

          'fill-opacity': [
            'interpolate',
            ['linear'],
            ['zoom'],

            12, 0,
            14, 0.29,
            17, 0.16,
            20, 0.07,
            22, 0.06
          ]
        }
      });

      mapa.addLayer({ id: 'mancha-trama-borrador', type: 'fill', source: 'mancha',
        filter: ['==', ['get', 'estado'], 'borrador'],
        paint: { 'fill-pattern': 'trama-borrador-verde', 'fill-opacity': [
          'interpolate', ['linear'], ['zoom'], 12, 0, 14, 0.75, 19, 0.38, 22, 0.3] } });
      mapa.addLayer({ id: 'mancha-contorno-borrador', type: 'line', source: 'mancha',
        filter: ['==', ['get', 'estado'], 'borrador'],
        paint: { 'line-color': '#16876B', 'line-width': 2.5, 'line-dasharray': [3, 2],
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0, 14, 0.75, 19, 0.85, 22, 0.9] } });
      mapa.addLayer({
        id: 'mancha-contorno',
        type: 'line',
        source: 'mancha',
        filter: ['==', ['get', 'estado'], 'publicado'],

        paint: {
          'line-color': '#16876B',
          'line-width': 2.5,

          'line-opacity': [
            'interpolate',
            ['linear'],
            ['zoom'],

            12, 0,
            14, 0.75,
            19, 0.85,
            22, 0.9
          ]
        }
      });

      mapa.addLayer({ id: 'referencia-centros-puntos', type: 'circle', source: 'referencia-centros',
        paint: { 'circle-radius': 5, 'circle-color': '#64748B', 'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 1.5 } });

      // ---------------------------------------
      // PERÍMETRO EN CONSTRUCCIÓN
      // ---------------------------------------

      mapa.addLayer({
        id: 'borrador-linea',
        type: 'line',
        source: 'borrador',

        paint: {
          'line-color': '#1168CC',
          'line-width': 3,
          'line-dasharray': [2, 1]
        }
      });

      mapa.addLayer({
        id: 'borrador-vertices',
        type: 'circle',
        source: 'borrador-puntos',

        paint: {
          'circle-color': '#1168CC',
          'circle-radius': 6,
          'circle-stroke-color': '#FFFFFF',
          'circle-stroke-width': 2
        }
      });

      // ---------------------------------------
      // GUÍAS DE CUADRAS
      // ---------------------------------------

      mapa.addLayer({id:'ejes-lineas',type:'line',source:'ejes',paint:{'line-color':['case',['get','activo'],'#2563EB','#64748B'],'line-width':['case',['get','activo'],3,2],'line-dasharray':[3,2]}});
      mapa.addLayer({id:'ejes-hitbox',type:'line',source:'ejes',paint:{'line-color':'#2563EB','line-opacity':0.01,'line-width':12}});
      mapa.addLayer({id:'ejes-extremos',type:'circle',source:'ejes-extremos',paint:{'circle-radius':5,'circle-color':['case',['get','inicio'],'#2563EB','#F59E0B'],'circle-stroke-color':'#FFFFFF','circle-stroke-width':1.5}});
      mapa.addLayer({
        id: 'guias-lineas',
        type: 'line',
        source: 'guias',

        paint: {
          'line-color': ['get', 'color'],

          'line-width': [
            'case',
            ['get', 'seleccionada'],
            3.5,
            2
          ],

          'line-opacity': [
            'case',
            ['get', 'seleccionada'],
            0.95,
            0.5
          ],

          'line-dasharray': [2, 1.5]
        }
      });

      // ---------------------------------------
      // PUESTOS
      // ---------------------------------------

      // Área de la cuadra, incluso sin carriles activos.
      mapa.addLayer({
        id: 'cuadras-hitbox', type: 'fill', source: 'cuadras-hitbox',
        paint: { 'fill-color': '#FFFFFF', 'fill-opacity': 0.001 }
      });

      // Área invisible de cada carril activo: permite abrir el menú
      // en los huecos o cuando todavía no tiene puestos.
      mapa.addLayer({
        id: 'carriles-hitbox',
        type: 'fill',
        source: 'carriles-hitbox',
        paint: { 'fill-color': '#FFFFFF', 'fill-opacity': 0.001 }
      });

      mapa.addLayer({
        id: 'puestos-relleno',
        type: 'fill',
        source: 'puestos',

        paint: {
          'fill-color': ['get', 'color'],
          'fill-opacity': ['case', ['==', ['get', 'activo'], false], 0.40, 0.88]
        }
      });

      mapa.addLayer({ id: 'puestos-inactivos-trama', type: 'fill', source: 'puestos',
        filter: ['==', ['get', 'activo'], false], paint: { 'fill-pattern': 'trama-puesto-inactivo' } });
      mapa.addLayer({
        id: 'puestos-borde',
        type: 'line',
        source: 'puestos',

        paint: {
          'line-color': '#FFFFFF',
          'line-width': 1
        }
      });

      // ---------------------------------------
      // SELECCIÓN MÚLTIPLE
      // ---------------------------------------

      mapa.addLayer({
        id: 'puestos-seleccionados',
        type: 'line',
        source: 'puestos',

        filter: [
          'in',
          ['get', 'id'],
          ['literal', []]
        ],

        paint: {
          'line-color': '#102C48',
          'line-width': 4,
          'line-opacity': 1
        }
      });

      // ---------------------------------------
      // DIVISIONES ENTRE PUESTOS
      // ---------------------------------------

      mapa.addLayer({
        id: 'divisiones-visibles',
        type: 'line',
        source: 'divisiones',

        paint: {
          'line-color': '#FFFFFF',
          'line-width': 1.5
        }
      });

      mapa.addLayer({
        id: 'division-resaltada',
        type: 'line',
        source: 'divisiones',

        filter: [
          '==',
          ['get', 'clave'],
          ''
        ],

        paint: {
          'line-color': '#173E57',
          'line-width': 3.5,
          'line-opacity': 0.9
        }
      });

      mapa.addLayer({
        id: 'divisiones-hitbox',
        type: 'line',
        source: 'divisiones',

        paint: {
          'line-color': '#FFFFFF',
          'line-width': 16,
          'line-opacity': 0.012
        }
      });

      // Vista previa separada del proyecto: solo se guarda al soltar.
      mapa.addLayer({ id: 'irregular-arrastre-relleno', type: 'fill', source: 'irregular-arrastre',
        paint: { 'fill-color': '#CF7298', 'fill-opacity': 0.55 } });
      mapa.addLayer({ id: 'irregular-arrastre-borde', type: 'line', source: 'irregular-arrastre',
        paint: { 'line-color': '#102C48', 'line-width': 3, 'line-dasharray': [2, 1] } });

      function mostrarArrastreIrregular(vertices?: Coordenada[]) {
        const fuente = mapa.getSource('irregular-arrastre') as GeoJSONSource | undefined;
        if (fuente) void fuente.setData(turf.featureCollection(vertices ? [poligono(vertices)] : []));
      }

      function iniciarArrastreIrregular(props: Record<string, unknown> | undefined,
          punto: {x: number; y: number}, origen: Coordenada, entrada: 'mouse' | 'touch') {
        if (modoRef.current !== 'ninguno' || arrastreRef.current || arrastreIrregularRef.current ||
            grupoRef.current || seleccionMultipleRef.current || Date.now() < ignorarClickContextualRef.current) return false;
        const sel = seleccionActualRef.current;
        if (props?.carril !== 'Irregular' || sel.seleccionados.length !== 1 ||
            props.id !== sel.seleccionados[0] || props.cuadraId !== sel.cuadraId) return false;
        const c = proyectoRef.current.cuadras.find(x => x.id === props.cuadraId);
        const p = c?.puestos.find(x => x.id === props.id);
        if (!c || !p?.vertices || p.vertices.length < 3) return false;
        arrastreIrregularRef.current = {
          cuadraId: c.id, puestoId: p.id, origen, pantalla: {x: punto.x, y: punto.y},
          originales: p.vertices, destino: null, entrada, panActivo: mapa.dragPan.isEnabled()
        };
        mapa.dragPan.disable();
        mapa.getCanvas().style.cursor = 'grab';
        setMenuContextual(null);
        return true;
      }

      function desplazarIrregular(punto: {x: number; y: number}, destino: Coordenada, entrada: 'mouse' | 'touch') {
        const a = arrastreIrregularRef.current;
        if (!a || a.entrada !== entrada) return;
        if (!a.destino && Math.hypot(punto.x - a.pantalla.x, punto.y - a.pantalla.y) < UMBRAL_ARRASTRE_IRREGULAR) return;
        if (!a.destino && Date.now() < ignorarClickContextualRef.current) {
          terminarArrastreIrregular(false);
          return;
        }
        if (!a.destino) {
          cancelarPulsacion();
          setMenuContextual(null);
          setMensaje('Desplaza el puesto irregular y suelta para confirmar. Esc para cancelar.');
        }
        ignorarClickRef.current = true;
        const nuevos = trasladarVerticesIrregulares(a.originales, a.origen, destino);
        if (nuevos.some(v => !Number.isFinite(v[0]) || !Number.isFinite(v[1]) || Math.abs(v[1]) >= 90)) {
          terminarArrastreIrregular(false); return;
        }
        a.destino = nuevos;
        mapa.getCanvas().style.cursor = 'grabbing';
        mostrarArrastreIrregular(a.destino);
      }

      function terminarArrastreIrregular(aplicar: boolean) {
        const a = arrastreIrregularRef.current;
        if (!a) return;
        arrastreIrregularRef.current = null;
        mostrarArrastreIrregular();
        if (a.panActivo) mapa.dragPan.enable();
        mapa.getCanvas().style.cursor = '';
        if (!a.destino) return; // un clic normal no modifica ni registra nada
        ignorarClickRef.current = true;
        // También bloquea el clic sintético de un arrastre táctil.
        ignorarClickContextualRef.current = Date.now() + 200;
        window.setTimeout(() => { ignorarClickRef.current = false; }, 150);
        if (!aplicar) { setMensaje('Desplazamiento cancelado. El puesto conserva su posición.'); return; }
        const actual = proyectoRef.current.cuadras.find(c => c.id === a.cuadraId)
            ?.puestos.find(p => p.id === a.puestoId);
        if (!actual?.vertices || actual.vertices !== a.originales) {
          setMensaje('El puesto cambió durante el desplazamiento. Inténtalo de nuevo.'); return;
        }
        const nuevo = a.destino;
        if (nuevo.every((v, i) => Math.abs(v[0] - a.originales[i][0]) < 1e-12 &&
            Math.abs(v[1] - a.originales[i][1]) < 1e-12)) {
          setMensaje('El puesto conserva su posición original.'); return;
        }
        editarVerticesIrregular(a.cuadraId, a.puestoId, nuevo,
            'Puesto irregular desplazado. Puedes deshacer el cambio.');
      }

      mapa.on('mousedown', 'puestos-relleno', e => {
        if (e.originalEvent.target !== mapa.getCanvas() || e.originalEvent.button !== 0 ||
            e.originalEvent.ctrlKey || e.originalEvent.metaKey || e.originalEvent.shiftKey || e.originalEvent.altKey) return;
        if (iniciarArrastreIrregular(e.features?.[0]?.properties ?? undefined, e.point,
            [e.lngLat.lng, e.lngLat.lat], 'mouse')) e.preventDefault();
      });
      mapa.on('touchstart', 'puestos-relleno', e => {
        if (e.originalEvent.target === mapa.getCanvas() && e.points.length === 1 &&
            iniciarArrastreIrregular(e.features?.[0]?.properties ?? undefined, e.points[0],
            [e.lngLat.lng, e.lngLat.lat], 'touch')) e.preventDefault();
      });
      mapa.on('mousemove', e => desplazarIrregular(e.point, [e.lngLat.lng, e.lngLat.lat], 'mouse'));
      mapa.on('touchstart', e => {
        if (e.points.length > 1) terminarArrastreIrregular(false);
      });
      mapa.on('touchmove', e => {
        if (e.points.length !== 1) { terminarArrastreIrregular(false); return; }
        desplazarIrregular(e.points[0], [e.lngLat.lng, e.lngLat.lat], 'touch');
      });
      mapa.on('mouseup', e => {
        if (e.originalEvent.button !== 0 || arrastreIrregularRef.current?.entrada !== 'mouse') return;
        if (arrastreIrregularRef.current.destino) desplazarIrregular(e.point, [e.lngLat.lng, e.lngLat.lat], 'mouse');
        terminarArrastreIrregular(true);
      });
      mapa.on('touchend', () => {
        if (arrastreIrregularRef.current?.entrada === 'touch') terminarArrastreIrregular(true);
      });
      mapa.on('touchcancel', () => terminarArrastreIrregular(false));
      mapa.on('mouseout', () => terminarArrastreIrregular(false));
      mapa.on('movestart', () => terminarArrastreIrregular(false));
      // Si se suelta fuera del lienzo, se cancela sin dejar el mapa bloqueado.
      const soltarFuera = () => terminarArrastreIrregular(false);
      const cancelarConEscape = (e: KeyboardEvent) => {
        if (e.key === 'Escape') terminarArrastreIrregular(false);
      };
      window.addEventListener('mouseup', soltarFuera);
      window.addEventListener('blur', soltarFuera);
      window.addEventListener('keydown', cancelarConEscape);
      mapa.once('remove', () => {
        window.removeEventListener('mouseup', soltarFuera);
        window.removeEventListener('blur', soltarFuera);
        window.removeEventListener('keydown', cancelarConEscape);
        arrastreIrregularRef.current = null;
      });

      // ---------------------------------------
      // CLIC SOBRE UN PUESTO
      // ---------------------------------------

      mapa.on(
          'click',
          'puestos-relleno',
          e => {
            if (
                modoRef.current !== 'ninguno' ||
                arrastreRef.current ||
                ignorarClickRef.current ||
                Date.now() < ignorarClickContextualRef.current
            ) {
              return;
            }

            const p =
                e.features?.[0]?.properties;

            if (
                typeof p?.cuadraId === 'string' &&
                typeof p?.id === 'string'
            ) {
              // Teclas modificadoras nativas.
              const aditivo =
                  e.originalEvent.ctrlKey ||
                  e.originalEvent.metaKey ||
                  seleccionMultipleRef.current;

              seleccionarRef.current(
                  p.id,
                  p.cuadraId,
                  aditivo
              );
            }
          }
      );

      // ---------------------------------------
      // CLIC SOBRE GUÍAS
      // ---------------------------------------

      mapa.on(
          'click',
          'guias-lineas',
          e => {
            if (
                modoRef.current !== 'ninguno' ||
                arrastreRef.current ||
                ignorarClickRef.current ||
                Date.now() < ignorarClickContextualRef.current
            ) {
              return;
            }

            const sobrePuesto =
                mapa.queryRenderedFeatures(
                    e.point,
                    {
                      layers: ['puestos-relleno']
                    }
                );

            if (sobrePuesto.length) return;

            const id =
                e.features?.[0]?.properties?.cuadraId;

            if (typeof id === 'string') {
              setCuadraId(id);
              setSeleccionados([]);
            }
          }
      );

      // ---------------------------------------
      // CLIC EN ESPACIO VACÍO
      // ---------------------------------------

      mapa.on('click', e => {
        if (
            modoRef.current !== 'ninguno' ||
            arrastreRef.current ||
            ignorarClickRef.current ||
            Date.now() < ignorarClickContextualRef.current
        ) {
          return;
        }

        const encontrados =
            mapa.queryRenderedFeatures(
                e.point,
                {
                  layers: [
                    'puestos-relleno',
                    'guias-lineas'
                  ]
                }
            );

        if (!encontrados.length) {
          setSeleccionados([]);
        }
      });

      // ---------------------------------------
      // CURSOR SOBRE PUESTOS
      // ---------------------------------------

      mapa.on(
          'mouseenter',
          'puestos-relleno',
          () => {
            if (
                modoRef.current === 'ninguno' &&
                !arrastreRef.current && !arrastreIrregularRef.current
            ) {
              mapa.getCanvas().style.cursor =
                  'pointer';
            }
          }
      );

      mapa.on(
          'mouseleave',
          'puestos-relleno',
          () => {
            if (!arrastreRef.current && !arrastreIrregularRef.current) {
              mapa.getCanvas().style.cursor =
                  modoRef.current === 'ninguno'
                      ? ''
                      : 'crosshair';
            }
          }
      );

      // ---------------------------------------
      // HOVER SOBRE DIVISIONES
      // ---------------------------------------

      mapa.on(
          'mousemove',
          'divisiones-hitbox',
          e => {
            if (
                modoRef.current !== 'ninguno' ||
                arrastreRef.current || arrastreIrregularRef.current
            ) {
              return;
            }

            const clave =
                e.features?.[0]?.properties?.clave;

            if (typeof clave === 'string') {
              mapa.setFilter(
                  'division-resaltada',
                  [
                    '==',
                    ['get', 'clave'],
                    clave
                  ]
              );

              mapa.getCanvas().style.cursor =
                  'col-resize';
            }
          }
      );

      mapa.on(
          'mouseleave',
          'divisiones-hitbox',
          () => {
            if (arrastreRef.current || arrastreIrregularRef.current) return;

            mapa.setFilter(
                'division-resaltada',
                [
                  '==',
                  ['get', 'clave'],
                  ''
                ]
            );

            mapa.getCanvas().style.cursor =
                modoRef.current === 'ninguno'
                    ? ''
                    : 'crosshair';
          }
      );

      // ---------------------------------------
      // COMENZAR ARRASTRE
      // ---------------------------------------

      const empezar = (
          props:
              Record<string, unknown> | undefined
      ) => {
        if (
            modoRef.current !== 'ninguno' ||
            !props
        ) {
          return false;
        }

        if (
            typeof props.cuadraId !== 'string' ||
            typeof props.anteriorId !== 'string' ||
            typeof props.siguienteId !== 'string' ||
            typeof props.carril !== 'string'
        ) {
          return false;
        }

        if (arrastreRef.current || arrastreIrregularRef.current) return false;
        comenzarGrupo('division');
        arrastreRef.current = {
          cuadraId: props.cuadraId,
          anteriorId: props.anteriorId,
          siguienteId: props.siguienteId,
          carril: props.carril as CarrilBase
        };

        ignorarClickRef.current = true;

        mapa.dragPan.disable();

        mapa.getCanvas().style.cursor =
            'col-resize';

        return true;
      };

      // ---------------------------------------
      // TERMINAR ARRASTRE
      // ---------------------------------------

      const terminar = () => {
        if (!arrastreRef.current) return;

        arrastreRef.current = null;
        finalizarGrupo('division');

        mapa.dragPan.enable();

        mapa.getCanvas().style.cursor = '';

        mapa.setFilter(
            'division-resaltada',
            [
              '==',
              ['get', 'clave'],
              ''
            ]
        );

        // Un arrastre no siempre genera un clic.
        // Evitamos bloquear el siguiente clic normal.
        window.setTimeout(
            () => {
              ignorarClickRef.current = false;
            },
            150
        );
      };

      mapa.on(
          'mousedown',
          'divisiones-hitbox',
          e => {
            if (e.originalEvent.button !== 0) return;
            if (
                empezar(
                    e.features?.[0]?.properties as
                        Record<string, unknown> | undefined
                )
            ) {
              e.preventDefault();
            }
          }
      );

      mapa.on(
          'touchstart',
          'divisiones-hitbox',
          e => {
            if (
                e.points.length === 1 &&
                empezar(
                    e.features?.[0]?.properties as
                        Record<string, unknown> | undefined
                )
            ) {
              e.preventDefault();
            }
          }
      );

      mapa.on('mousemove', e => {
        if (arrastreRef.current) {
          moverDivision(
              arrastreRef.current,
              [
                e.lngLat.lng,
                e.lngLat.lat
              ]
          );
        }
      });

      mapa.on('touchmove', e => {
        if (
            arrastreRef.current &&
            e.points.length === 1
        ) {
          moverDivision(
              arrastreRef.current,
              [
                e.lngLat.lng,
                e.lngLat.lat
              ]
          );
        }
      });

      mapa.on('mouseup', terminar);
      mapa.on('touchend', terminar);
      mapa.on('touchcancel', terminar);
      mapa.on('mouseout', terminar);
      window.addEventListener('mouseup', terminar);
      window.addEventListener('blur', terminar);
      mapa.once('remove', () => {
        window.removeEventListener('mouseup', terminar);
        window.removeEventListener('blur', terminar);
      });

      // ---------------------------------------
      // CENTRAR EN TIANGUIS GUARDADO
      // ---------------------------------------

      const guardado = proyectoRef.current;

      if (
          guardado.tianguis?.vertices.length &&
          guardado.tianguis.vertices.length >= 3
      ) {
        const b = turf.bbox(
            poligono(guardado.tianguis.vertices)
        );

        mapa.fitBounds(
            [
              [b[0], b[1]],
              [b[2], b[3]]
            ],
            {
              padding: 80,
              maxZoom: 17.5
            }
        );
      } else {
        encuadrarTianguis(distribuciones(guardado).map(d => d.tianguis));
      }

      setListo(true);
    });

    // ---------------------------------------
    // DIBUJO DE PERÍMETRO Y CUADRAS
    // ---------------------------------------

    mapa.on('click', e => {
      if (Date.now() < ignorarClickContextualRef.current) return;
      if (ignorarClickRef.current) {
        ignorarClickRef.current = false;
        return;
      }

      const p: Coordenada = [
        e.lngLat.lng,
        e.lngLat.lat
      ];

      if (modoRef.current === 'eje') {
        const nuevos = [...verticesRef.current,p];
        verticesRef.current=nuevos; setVertices(nuevos);
        setMensaje(`${nuevos.length} vértices del eje. Guarda al terminar.`); return;
      }
      if (modoRef.current === 'editar-eje') {
        menuEnPunto(e.point.x,e.point.y,e.originalEvent.clientX,e.originalEvent.clientY); return;
      }
      if (modoRef.current === 'editar-perimetro') {
        menuEnPunto(e.point.x, e.point.y, e.originalEvent.clientX, e.originalEvent.clientY);
        return;
      }
      if (modoRef.current === 'perimetro' || modoRef.current === 'irregular') {
        const nuevos = [
          ...verticesRef.current,
          p
        ];

        verticesRef.current = nuevos;
        setVertices(nuevos);

        setMensaje(
            `${nuevos.length} vértices. ` +
            (modoRef.current === 'irregular'
                ? 'Pulsa «Cerrar puesto» al terminar.'
                : 'Pulsa «Cerrar perímetro» al terminar.')
        );
      }

      else if (modoRef.current === 'cuadra') {
        if (!proyectoRef.current.tianguis) return;
        if (!primerPuntoRef.current) {
          primerPuntoRef.current = p;

          setMensaje(
              'Marca la esquina final de la cuadra.'
          );

          return;
        }

        const inicio =
            primerPuntoRef.current;

        const distancia = turf.distance(
            turf.point(inicio),
            turf.point(p),
            { units: 'meters' }
        );

        if (distancia < 10) {
          setMensaje(
              'La cuadra debe medir al menos 10 metros.'
          );

          return;
        }

        const id =
            `C${++numeroCuadraRef.current}`;

        cambiarProyecto(anterior => ({
          ...anterior,

          cuadras: [
            ...anterior.cuadras,

            {
              id,
              ejeId: ejeSeleccionadoRef.current,

              tramo: {
                inicio,
                fin: p
              },

              tipoCalle: 'local',
              recorte: 0,
              anchoPerimetral: ANCHO_PERIMETRAL_INICIAL,
              anchoCentral: 1.1,
              guiasManuales: null,
              modoCentral: 'doble',
              carrilesDesactivados: [],
              puestos: []
            }
          ]
        }));

        setCuadraId(id);
        setSeleccionados([]);

        primerPuntoRef.current = null;

        modoRef.current = 'ninguno';
        setModo('ninguno');

        mapa.getCanvas().style.cursor = '';

        setMensaje(
            `Cuadra ${id} creada; ` +
            'las demás se conservaron.'
        );
      }
    });

    mapa.on('error', e => {
      console.error('MapLibre:', e.error);
    });

    return () => {
      cancelarPulsacion();
      superficie.removeEventListener('touchstart', iniciarPulsacion);
      superficie.removeEventListener('touchmove', moverPulsacion);
      superficie.removeEventListener('touchend', finalizarPulsacion);
      superficie.removeEventListener('touchcancel', finalizarPulsacion);
      superficie.removeEventListener('click', evitarClickPosterior, true);
      observer.disconnect();

      marcadoresRef.current.forEach(
          m => m.remove()
      );

      pinRef.current?.remove();

      mapaRef.current = null;
      mapa.remove();
    };
  }, []);

  // ------------------------------------------------
  // CÁMARA
  // ------------------------------------------------

  useEffect(() => {
    if (listo) {
      mapaRef.current?.setPitch(pitch);
      mapaRef.current?.setBearing(bearing);
    }

  }, [
    listo,
    pitch,
    bearing
  ]);

  // ------------------------------------------------
  // ZOOM PROPORCIONAL
  // ------------------------------------------------

  useEffect(() => {
    const m = mapaRef.current;

    if (!listo || !m) return;

    for (
        const [id, base] of Object.entries(
        ANCHOS_Z17
    )
        ) {
      if (
          !m.getLayer(id) ||
          !(id in originalesRef.current)
      ) {
        continue;
      }

      m.setPaintProperty(
          id,
          'line-width',

          zoomProporcional
              ? [
                'interpolate',
                ['exponential', 2],
                ['zoom'],

                14, base * anchoCalle / 8,
                17, base * anchoCalle,
                20, base * anchoCalle * 8,
                22, base * anchoCalle * 32
              ]

              : originalesRef.current[id]
      );
    }

  }, [
    listo,
    anchoCalle,
    zoomProporcional
  ]);

  // ------------------------------------------------
  // ACTUALIZAR TODAS LAS GEOMETRÍAS
  // ------------------------------------------------

  useEffect(() => {
    const mapa = mapaRef.current;

    if (!listo || !mapa) return;

    const poner = (
        id: string,
        data: Parameters<
            GeoJSONSource['setData']
        >[0]
    ) => {
      const src = mapa.getSource(
          id
      ) as GeoJSONSource | undefined;

      if (src) {
        void src.setData(data);
      }
    };

    // ---------------------------------------
    // MANCHA
    // ---------------------------------------

    const v = modo === 'editar-perimetro' ? vertices : (perimetroPendiente ?? proyecto.tianguis?.vertices);

    poner(
        'mancha',

        v && v.length >= 3
            ? turf.featureCollection([
              turf.feature(poligono(v).geometry, { tianguisId: perimetroPendiente ? '' : proyecto.tianguis?.id ?? '', estado: perimetroPendiente ? 'borrador' : proyecto.tianguis?.estado ?? 'borrador' })
            ])
            : turf.featureCollection([])
    );

    // ---------------------------------------
    // OTROS TIANGUIS (solo lectura, filtrados por día)
    // ---------------------------------------
    const referencias = mostrarOtros ? (proyecto.otrosTianguis ?? [])
        .filter(d => coincideDia(d.tianguis, filtroDia)) : [];
    poner('referencia-mancha', turf.featureCollection(referencias
        .filter(d => d.tianguis.vertices.length >= 3)
        .map(d => turf.feature(poligono(d.tianguis.vertices).geometry, { tianguisId: d.tianguis.id, estado: d.tianguis.estado }))));
    poner('referencia-centros', turf.featureCollection(referencias
        .filter(d => d.tianguis.vertices.length >= 3)
        .map(d => turf.feature(turf.pointOnFeature(poligono(d.tianguis.vertices)).geometry,
            { tianguisId: d.tianguis.id }))));
    const puestosReferencia = referencias.flatMap(d => d.cuadras.flatMap(c => {
      const g = obtenerGuias(c, d.anchoVisual ?? 1.75);
      return c.puestos.map(p => figuraPuesto(c, g, p));
    }));
    poner('referencia-puestos', turf.featureCollection(puestosReferencia));

    // ---------------------------------------
    // BORRADOR
    // ---------------------------------------

    poner(
        'borrador',

        modo !== 'editar-perimetro' && vertices.length >= 2
            ? turf.featureCollection([
              turf.lineString(modo === 'irregular' && vertices.length >= 3
                    ? [...vertices, vertices[0]] : vertices)
            ])
            : turf.featureCollection([])
    );

    poner(
        'borrador-puntos',
        turf.featureCollection(
            (modo === 'editar-perimetro' || modo === 'editar-eje' ? [] : vertices).map(p => turf.point(p))
        )
    );

    // ---------------------------------------
    // GUÍAS DE TODAS LAS CUADRAS
    // ---------------------------------------
    const ejesMapa = mostrarEjes && modo !== 'perimetro' ? ejesDe(proyecto.tianguis).filter(e => e.vertices.length >= 2 && !((modo === 'editar-eje' || modo === 'eje') && e.id === ejeEdicionRef.current)) : [];
    poner('ejes',turf.featureCollection(ejesMapa.map(e=>turf.lineString(e.vertices,{ejeId:e.id,activo:e.id===ejeActivo?.id}))));
    poner('ejes-extremos',turf.featureCollection(ejesMapa.flatMap(e=>[turf.point(e.vertices[0],{inicio:true}),turf.point(e.vertices[e.vertices.length-1],{inicio:false})])));

    const guias =
        proyecto.cuadras.flatMap(c => {
          const g = obtenerGuias(
              c,
              anchoCalle
          );

          const props = {
            cuadraId: c.id,
            seleccionada: c.id === cuadraId
          };

          return [
            turf.lineString(
                g.a,
                {
                  ...props,
                  color: '#149D70'
                }
            ),

            turf.lineString(
                g.b,
                {
                  ...props,
                  color: '#D28B27'
                }
            ),

            turf.lineString(
                [seccion(c, g, 0)['Central A'][1], seccion(c, g, 1)['Central A'][1]],

                {
                  ...props,
                  color: '#62718A'
                }
            )
          ];
        });

    poner(
        'guias',
        turf.featureCollection(guias)
    );

    // ---------------------------------------
    // TODOS LOS PUESTOS
    // ---------------------------------------

    const areasCuadras = proyecto.cuadras.flatMap(c => {
      const g = obtenerGuias(c, anchoCalle);
      const extremos = Object.values(geometriaCarriles(c, g));
      const vertices = extremos.flatMap(e => [...e.inicio, ...e.fin]);
      const envolvente = turf.convex(turf.featureCollection(vertices.map(v => turf.point(v))));
      if (!envolvente) return [];
      envolvente.properties = { cuadraId: c.id };
      return [envolvente];
    });
    poner('cuadras-hitbox', turf.featureCollection(areasCuadras));

    const areasCarriles = proyecto.cuadras.flatMap(c => {
      const g = obtenerGuias(c, anchoCalle);
      return carrilesDe(c).map(carril => {
        const figura = poligonoParte(c, g, { id: '', carril, desde: 0, hasta: 1 });
        figura.properties = { cuadraId: c.id, carril };
        return figura;
      });
    });
    poner('carriles-hitbox', turf.featureCollection(areasCarriles));

    const figuras =
        proyecto.cuadras.flatMap(c => {
          const g = obtenerGuias(
              c,
              anchoCalle
          );

          return c.puestos.map(p => {
            const figura = figuraPuesto(
                c,
                g,
                p
            );

            figura.properties = {
              id: p.id,
              cuadraId: c.id,
              carril: p.carril,
              referencia: referenciaPuesto(p.id),
              color: colorPuesto(p, modoColor, categorias),
              activo: puestoActivo(p)
            };

            return figura;
          });
        });

    poner(
        'puestos',
        turf.featureCollection(figuras)
    );

    // ---------------------------------------
    // DIVISIONES EDITABLES
    // ---------------------------------------

    // Solamente se editan las divisiones
    // entre puestos simples de la misma fila.
    //
    // Los fusionados se pueden separar primero.

    const divisiones =
        proyecto.cuadras.flatMap(c => {
          if (
              c.id !== cuadraId ||
              modo !== 'ninguno'
          ) {
            return [];
          }

          const g = obtenerGuias(
              c,
              anchoCalle
          );

          return carrilesDe(c).flatMap(
              carril => {
                const orden = c.puestos
                    .filter(
                        p =>
                            p.carril === carril &&
                            !p.partes
                    )
                    .sort(
                        (a, b) =>
                            a.desde - b.desde
                    );

                const resultado = [];

                for (
                    let i = 0;
                    i < orden.length - 1;
                    i++
                ) {
                  const a = orden[i];
                  const b = orden[i + 1];

                  if (
                      Math.abs(
                          a.hasta - b.desde
                      ) > TOL
                  ) {
                    continue;
                  }

                  const extremos = seccion(c, g, a.hasta)[carril];

                  resultado.push(
                      turf.lineString(
                          extremos,
                          {
                            clave:
                                `${c.id}|${a.id}|${b.id}`,

                            cuadraId: c.id,
                            anteriorId: a.id,
                            siguienteId: b.id,
                            carril
                          }
                      )
                  );
                }

                return resultado;
              }
          );
        });

    poner(
        'divisiones',
        turf.featureCollection(divisiones)
    );

  }, [
    listo,
    proyecto,
    cuadraId,
    anchoCalle,
    vertices,
    perimetroPendiente,
    modo,
    filtroDia,
    mostrarOtros, mostrarEjes, ejeActivo?.id, modoColor, categorias
  ]);

  // ------------------------------------------------
  // RESALTAR TODOS LOS PUESTOS SELECCIONADOS
  // ------------------------------------------------

  useEffect(() => {
    const m = mapaRef.current;

    if (
        listo &&
        m?.getLayer('puestos-seleccionados')
    ) {
      m.setFilter(
          'puestos-seleccionados',
          [
            'in',
            ['get', 'id'],
            ['literal', seleccionados]
          ]
      );
    }

  }, [
    listo,
    seleccionados
  ]);

  // ------------------------------------------------
  // PIN DEL TIANGUIS
  // ------------------------------------------------

  useEffect(() => {
    pinRef.current?.remove();
    pinRef.current = null;

    const m = mapaRef.current;
    const t = proyecto.tianguis;

    if (
        !listo ||
        !m ||
        !t || modo !== 'ninguno' || formularioAbierto ||
        t.vertices.length < 3
    ) {
      return;
    }

    const p = coord(
        turf.pointOnFeature(
            poligono(t.vertices)
        ).geometry.coordinates
    );

    let popup: Popup | null = null;
    const pin = new Marker({
      color: '#287FC0'
    })
        .setLngLat(p)
        .addTo(m);

    pin.getElement().style.cursor =
        'pointer';
    pin.getElement().addEventListener('contextmenu', e => {
      e.preventDefault();
      e.stopPropagation();
      if (Date.now() < ignorarClickContextualRef.current) return;
      popup?.remove();
      abrirMenuTianguis([t.id], e.clientX, e.clientY);
    });

    pin.getElement().addEventListener(
        'click',
        e => {
          e.stopPropagation();

          const contenido =
              document.createElement('div');

          const titulo =
              document.createElement('strong');

          titulo.textContent = t.nombre;

          const datos =
              document.createElement('p');

          datos.textContent =
              `${t.dias.join(', ')} · ${t.apertura}–${t.cierre} · ${t.estado === 'publicado' ? 'Publicado' : 'Borrador'}`;

          contenido.append(
              titulo,
              datos
          );

          popup?.remove();
          popup = new Popup({
            offset: 25
          })
              .setLngLat(p)
              .setDOMContent(contenido)
              .addTo(m);
        }
    );

    pinRef.current = pin;

    return () => {
      popup?.remove();
      pin.remove();
    };

  }, [
    listo,
    proyecto.tianguis,
    modo,
    formularioAbierto
  ]);

  // ------------------------------------------------
  // AGREGAR PUESTO
  // ------------------------------------------------

  function agregarPuesto(id: string, carril: CarrilBase, punto?: number) {
    const base = proyectoRef.current;
    const c = base.cuadras.find(x => x.id === id);
    if (!base.tianguis || modoRef.current !== 'ninguno' || !c || !carrilesDe(c).includes(carril)) return;
    const ancho = anchoRef.current;
    const g = obtenerGuias(c, ancho);
    let opciones: ReturnType<typeof opcionesCarril>;
    try {
      opciones = opcionesCarril(base, c, g, carril, punto);
    } catch {
      setMensaje('No se pudo comprobar el espacio libre del carril. No se creó el puesto.');
      return;
    }
    const nuevoId = nuevoUUID();
    const crear = (desde: number, hasta: number): Puesto => ({
      id: nuevoId, carril, desde, hasta
    });
    const probar = (puestos: Puesto[]) => {
      if (comprobarSolapes(puestos)) return false;
      const aplicado = actualizarCuadra(id, actual => ({ ...actual, puestos }));
      if (aplicado) {
        setMensaje(`Puesto ${referenciaPuestoActual(proyectoRef.current,nuevoId)} agregado.`);
      }
      return aplicado;
    };
    // Primero ocupar huecos de todos los tramos (o solo el tramo elegido).
    // Un candidato rechazado por la validación global no bloquea los demás.
    for (const h of opciones.huecos) {
      if (probar([...c.puestos, crear(h.desde, h.hasta)])) return;
    }
    // Si había espacio aparente pero la geometría lo rechazó, no subdividir
    // silenciosamente en otro lugar. Se conserva el aviso de la validación.
    if (opciones.huecos.length) return;
    // Solo subdividir cuando el tramo solicitado ya no tiene huecos suficientes.
    for (const p of opciones.divisibles) {
      const mitad = (p.desde + p.hasta) / 2;
      if (probar([
        ...c.puestos.map(x => x.id === p.id ? { ...x, hasta: mitad } : x),
        crear(mitad, p.hasta)
      ])) return;
    }
    if (!opciones.divisibles.length) {
      setMensaje(punto === undefined
          ? 'No hay espacio libre suficiente (mínimo 1.5 m) ni puestos simples que se puedan dividir.'
          : 'Este tramo no tiene espacio libre suficiente (mínimo 1.5 m) ni puestos simples que se puedan dividir.');
    }
  }

  // ------------------------------------------------
  // ELIMINAR PUESTOS SELECCIONADOS
  // ------------------------------------------------

  function eliminarCarril(id: string, carril: CarrilBase) {
    const c = proyecto.cuadras.find(x => x.id === id);
    if (!c || !carrilesDe(c).includes(carril)) return;
    setMenuContextual(null);
    const afectados = c.puestos.filter(p => piezasOcupando(p, carril).length > 0);
    const cruzados = afectados.filter(p => piezas(p).some(x => x.carril !== carril));
    if (cruzados.some(tieneDatosComerciales)) { setMensaje('Retira los datos comerciales y activa los puestos fusionados afectados antes de eliminar parcialmente sus carriles.'); return; }
    const detalle = cruzados.length
        ? ` ${cruzados.length} puesto(s) fusionado(s) también ocupan otra fila: ` +
          'se recuperarán como puestos independientes las partes de la fila conservada.'
        : '';
    if (!window.confirm(`¿Eliminar ${nombreCarrilEspacial(proyectoRef.current.tianguis,c,carril)} de la cuadra ${referenciasCuadras(proyectoRef.current.tianguis,proyectoRef.current.cuadras).get(c.id)?.codigo ?? c.id}? ` +
        `Se eliminarán los espacios de ${afectados.length} puesto(s) en este carril.` + detalle)) return;
    actualizarCuadra(id, actual => ({
      ...actual,
      carrilesDesactivados: [...new Set([...actual.carrilesDesactivados, carril])],
      puestos: puestosSinCarril(actual.puestos, carril)
    }));
    setSeleccionados([]);
    setMensaje(`Carril ${nombreCarrilEspacial(proyectoRef.current.tianguis,c,carril)} eliminado. Puedes restaurarlo vacío desde el panel.`);
  }

  function restaurarCarril(id: string, carril: CarrilBase) {
    const cuadra = proyectoRef.current.cuadras.find(c=>c.id===id);
    if (!cuadra) return;
    actualizarCuadra(id, c => ({
      ...c,
      carrilesDesactivados: c.carrilesDesactivados.filter(x => x !== carril)
    }));
    setMenuContextual(null);
    setMensaje(`Carril ${nombreCarrilEspacial(proyectoRef.current.tianguis,cuadra,carril)} restaurado, sin puestos.`);
  }

  function eliminarCuadra(id: string) {
    if (modoRef.current !== 'ninguno' || formularioAbierto) return;
    const c = proyectoRef.current.cuadras.find(x => x.id === id);
    if (!c) return;
    setMenuContextual(null);
    if (!window.confirm(`¿Eliminar la cuadra ${c.id} completa? Se eliminarán sus ${c.puestos.length} puestos, carriles y guías. Puedes deshacer esta operación.`)) return;
    cambiarProyecto(p => ({ ...p, cuadras: p.cuadras.filter(x => x.id !== id) }));
    setCuadraId(actual => actual === id ? proyectoRef.current.cuadras[0]?.id ?? null : actual);
    setSeleccionados([]);
    setMensaje(`Cuadra ${id} eliminada. Puedes deshacer el cambio.`);
  }

  function eliminarTianguis(id = proyectoRef.current.tianguis?.id) {
    if (!puedeCambiarActivo() || !id) return;
    const actual = proyectoRef.current;
    const objetivo = distribuciones(actual).find(d => d.tianguis.id === id);
    if (!objetivo) return;
    setMenuContextual(null);
    const cantidad = objetivo.cuadras.reduce((n, c) => n + c.puestos.length, 0);
    if (!window.confirm(`¿Eliminar el tianguis «${objetivo.tianguis.nombre}», sus ${objetivo.cuadras.length} cuadras y ${cantidad} puestos? Puedes deshacer esta operación.`)) return;
    if (!cambiarProyecto(p => quitarDistribucion(p, filtroDia, id), false)) return;
    const siguiente = proyectoRef.current;
    if (actual.tianguis?.id === id) {
      setCuadraId(siguiente.cuadras[0]?.id ?? null);
      if (siguiente.tianguis) encuadrarTianguis([siguiente.tianguis]);
      setSeleccionados([]);
    }
    setMensaje(`Tianguis «${objetivo.tianguis.nombre}» eliminado. Puedes deshacer el cambio.`);
  }

  function eliminarSeleccionados() {
    if (
        !cuadraActual ||
        !seleccionados.length
    ) {
      return;
    }

    if (cuadraActual.puestos.some(p=>seleccionados.includes(p.id)&&tieneDatosComerciales(p)) && !window.confirm('¿Eliminar los puestos seleccionados y sus datos comerciales? Los comerciantes y categorías permanecerán registrados. Puedes deshacer esta operación.')) return;
    actualizarCuadra(
        cuadraActual.id,
        c => ({
          ...c,

          puestos: c.puestos.filter(
              p => !seleccionados.includes(p.id)
          )
        })
    );

    setSeleccionados([]);

    setMensaje(
        'Puestos eliminados. ' +
        'Los huecos permanecen libres. Puedes deshacer el cambio.'
    );
  }

  // ------------------------------------------------
  // CAMBIAR MODALIDAD CENTRAL
  // ------------------------------------------------

  function cambiarModoCentral(
      nuevo: ModoCentral
  ) {
    if (
        !cuadraActual ||
        nuevo === cuadraActual.modoCentral
    ) {
      return;
    }

    const centrales =
        cuadraActual.puestos.filter(
            p => esCentral(p.carril)
        );

    if (
        centrales.length &&
        !window.confirm(
            `Esta cuadra tiene ${centrales.length} ` +
            'puestos centrales. Cambiar la modalidad ' +
            'eliminará SOLO esos puestos. ¿Continuar?'
        )
    ) {
      return;
    }

    actualizarCuadra(
        cuadraActual.id,
        c => ({
          ...c,
          modoCentral: nuevo,
          // El cambio de modalidad vuelve a habilitar sus filas centrales.
          // Los laterales desactivados permanecen desactivados.
          carrilesDesactivados: c.carrilesDesactivados.filter(x => !esCentral(x)),

          puestos: c.puestos.filter(
              p => !esCentral(p.carril)
          )
        })
    );

    setSeleccionados([]);

    setMensaje(
        nuevo === 'doble'
            ? 'Dos filas centrales.'
            : nuevo === 'sencilla'
                ? 'Fila central sencilla de ancho completo.'
                : 'Sin filas centrales.'
    );
  }

  // ------------------------------------------------
  // FUSIONAR TODOS LOS PUESTOS SELECCIONADOS
  // ------------------------------------------------

  function fusionarSeleccionados() {
    if (!cuadraActual) return;

    const {
      valido,
      razon,
      partes
    } = validarFusion(
        cuadraActual,
        seleccionados
    );

    if (!valido) {
      setMensaje(razon);
      return;
    }

    // Una fila: unión longitudinal.
    // Dos filas: unión de polígonos, posiblemente en L.
    const carriles = new Set(
        partes.map(p => p.carril)
    );

    const unico = carriles.size === 1;

    const carril: Carril = unico
        ? partes[0].carril
        : 'Central fusionado';

    const nuevo: Puesto = {
      id: nuevoUUID(),
      carril,

      desde: Math.min(
          ...partes.map(p => p.desde)
      ),

      hasta: Math.max(
          ...partes.map(p => p.hasta)
      ),

      // Preservar los puestos originales
      // para permitir separarlos después.
      partes: partes.map(
          p => ({ ...p })
      )
    };

    const conjunto = new Set(
        seleccionados
    );

    const aplicado = actualizarCuadra(
        cuadraActual.id,
        c => ({
          ...c,

          puestos: [
            ...c.puestos.filter(
                p => !conjunto.has(p.id)
            ),

            nuevo
          ]
        })
    );

    if (!aplicado) return;

    setSeleccionados([
      nuevo.id
    ]);

    setMensaje(
        `${seleccionados.length} puestos ` +
        `fusionados en ${referenciaPuestoActual(proyectoRef.current,nuevo.id)}. ` +
        'Puedes separarlos para recuperar sus divisiones.'
    );
  }

  // ------------------------------------------------
  // SEPARAR PUESTO FUSIONADO
  // ------------------------------------------------

  function separarFusionado() {
    if (
        !cuadraActual ||
        seleccionados.length !== 1
    ) {
      return;
    }

    const fusion = cuadraActual.puestos.find(
        p => p.id === seleccionados[0]
    );

    if (!fusion?.partes?.length) {
      return;
    }

    if (tieneDatosComerciales(fusion)) { setMensaje('Retira los datos comerciales y activa el puesto antes de separarlo.'); return; }

    const originales = fusion.partes.map(
        p => ({
          id: p.id,
          carril: p.carril,
          desde: p.desde,
          hasta: p.hasta
        })
    );

    const aplicado = actualizarCuadra(
        cuadraActual.id,
        c => ({
          ...c,

          puestos: [
            ...c.puestos.filter(
                p => p.id !== fusion.id
            ),

            ...originales
          ]
        })
    );

    if (!aplicado) return;

    setSeleccionados([]);

    setMensaje(
        'Puesto separado. Se recuperaron ' +
        'los puestos anteriores a la fusión.'
    );
  }

  // ------------------------------------------------
  // MARCADORES DE BANQUETAS Y BOTONES +
  // ------------------------------------------------

  useEffect(() => {
    marcadoresRef.current.forEach(
        m => m.remove()
    );

    marcadoresRef.current = [];

    const m = mapaRef.current;
    const c = cuadraActual;

    if (
        !listo ||
        !m ||
        !c ||
        modo !== 'ninguno'
    ) {
      return;
    }

    const g = obtenerGuias(
        c,
        anchoCalle
    );

    const nuevos: Marker[] = [];
    const limpiarGestos: (() => void)[] = [];

    function vincularMenuMarcador(el: HTMLElement, abrir: (x: number, y: number) => void) {
      let temporizador: number | undefined;
      let toque: { x: number; y: number } | null = null;
      const cancelar = () => {
        if (temporizador !== undefined) window.clearTimeout(temporizador);
        temporizador = undefined;
        toque = null;
      };
      el.addEventListener('contextmenu', e => {
        e.preventDefault(); e.stopPropagation(); cancelar();
        if (Date.now() >= ignorarClickContextualRef.current) abrir(e.clientX, e.clientY);
      });
      el.addEventListener('touchstart', e => {
        cancelar();
        if (e.touches.length !== 1) return;
        toque = {x: e.touches[0].clientX, y: e.touches[0].clientY};
        temporizador = window.setTimeout(() => {
          if (!toque || arrastreRef.current || arrastreIrregularRef.current?.destino) return;
          abrir(toque.x, toque.y);
          ignorarClickContextualRef.current = Date.now() + 1000;
          cancelar();
        }, TIEMPO_PULSACION);
      }, {passive: true});
      el.addEventListener('touchmove', e => {
        if (toque && (e.touches.length !== 1 || Math.hypot(e.touches[0].clientX - toque.x,
            e.touches[0].clientY - toque.y) > TOL_PULSACION)) cancelar();
      }, {passive: true});
      el.addEventListener('touchend', cancelar);
      el.addEventListener('touchcancel', cancelar);
      limpiarGestos.push(cancelar);
      return cancelar;
    }
    const abrirMenuCuadra = (x: number, y: number) => abrirMenuContextual({
      x, y, cuadraId: c.id, puestoId: null, carriles: []
    });

    // ---------------------------------------
    // GUÍAS ARRASTRABLES
    // ---------------------------------------

    for (
        const lado of ['a', 'b'] as const
        ) {
      for (
          const extremo of [0, 1] as const
          ) {
        const el =
            document.createElement('div');

        el.title =
            `Mover orilla ${lado.toUpperCase()}, ` +
            `extremo ${extremo + 1} · clic derecho: opciones de la cuadra`;

        Object.assign(
            el.style,
            {
              width: '18px',
              height: '18px',
              borderRadius: '50%',
              background: '#fff',

              border:
                  `4px solid ${
                      lado === 'a'
                          ? '#149D70'
                          : '#D28B27'
                  }`,

              boxShadow: '0 1px 6px #0007',
              cursor: 'grab'
            }
        );

        const marker = new Marker({
          element: el,
          draggable: true,
          anchor: 'center'
        })
            .setLngLat(
                g[lado][extremo]
            )
            .addTo(m);

        const cancelarMenu = vincularMenuMarcador(el, abrirMenuCuadra);
        marker.on('dragstart', () => { cancelarMenu(); setMenuContextual(null); });
        marker.on('dragend', () => {
          cancelarMenu();
          const p = marker.getLngLat();

          const aplicado = actualizarCuadra(
              c.id,
              actual => {
                const prev = obtenerGuias(
                    actual,
                    anchoCalle
                );

                const copia: Guias = {
                  a: [
                    [...prev.a[0]],
                    [...prev.a[1]]
                  ],

                  b: [
                    [...prev.b[0]],
                    [...prev.b[1]]
                  ]
                };

                copia[lado][extremo] = [
                  p.lng,
                  p.lat
                ];

                if (!guiasValidas(actual, copia)) {
                  setMensaje('La guía no puede invertirse, cruzar la calle ni quedar por debajo de 0.5 m de longitud proyectada.');
                  return actual;
                }
                const carril = lado === 'a' ? 'Perimetral A' : 'Perimetral B';
                try {
                  return {
                    ...actual,
                    guiasManuales: copia,
                    puestos: conservarPuestosAlProlongar(
                        proyectoRef.current, actual, prev, copia, carril)
                  };
                } catch {
                  setMensaje('No se pudo comprobar el espacio libre al prolongar el carril.');
                  return actual;
                }
              }
          );
          if (!aplicado) marker.setLngLat(g[lado][extremo]);
        });

        nuevos.push(marker);
      }
    }

    // ---------------------------------------
    // EXTREMOS LONGITUDINALES DEL TRAMO CENTRAL
    // ---------------------------------------
    if (carrilesDe(c).some(esCentral)) {
      const centro = (cuadra: Cuadra, guias: Guias, extremo: 0 | 1): Coordenada =>
          seccion(cuadra, guias, extremo)['Central A'][1];
      for (const extremo of [0, 1] as const) {
        const el = document.createElement('div');
        el.title = `Ajustar longitud central: ${extremo === 0 ? 'inicio' : 'fin'} · clic derecho: opciones de la cuadra`;
        Object.assign(el.style, {
          width: '15px', height: '15px', borderRadius: '50%', background: '#fff',
          border: '3px solid #516FAD', boxShadow: '0 1px 4px #0005', cursor: 'grab'
        });
        const original = centro(c, g, extremo);
        const marker = new Marker({ element: el, draggable: true, anchor: 'center' })
            .setLngLat(original).addTo(m);
        const calcular = (actual: Cuadra, guias: Guias): [number, number] | null => {
          const p = marker.getLngLat();
          const x = marcoCuadra(actual).local([p.lng, p.lat])[0];
          const limites: [number, number] = [...limitesCentrales(actual)];
          limites[extremo] = x;
          if (!Number.isFinite(x) || limites[1] - limites[0] < 0.5 ||
              !guiasValidas({ ...actual, limitesCentrales: limites }, guias)) return null;
          return limites;
        };
        const cancelarMenu = vincularMenuMarcador(el, abrirMenuCuadra);
        marker.on('dragstart', () => { cancelarMenu(); setMenuContextual(null); });
        marker.on('drag', () => {
          const limites = calcular(c, g);
          if (limites) marker.setLngLat(centro({ ...c, limitesCentrales: limites }, g, extremo));
        });
        marker.on('dragend', () => {
          cancelarMenu();
          const aplicado = actualizarCuadra(c.id, actual => {
            const guias = obtenerGuias(actual, anchoRef.current);
            const limites = calcular(actual, guias);
            if (!limites) {
              setMensaje('El tramo central no puede invertirse ni quedar por debajo de 0.5 m o atravesar guías cruzadas.');
              return actual;
            }
            if (Math.abs(limites[extremo] - limitesCentrales(actual)[extremo]) < 1e-4) return actual;
            try {
              return ajustarLongitudCentral(proyectoRef.current, actual, guias, limites);
            } catch {
              setMensaje('No se pudo comprobar el espacio libre del tramo central.');
              return actual;
            }
          });
          if (!aplicado) marker.setLngLat(original);
          else setMensaje('Longitud central ajustada. Puedes deshacer el cambio.');
        });
        nuevos.push(marker);
      }
    }

    // ---------------------------------------
    // VÉRTICES DEL PUESTO IRREGULAR SELECCIONADO
    // ---------------------------------------
    const irregular = seleccionados.length === 1
        ? c.puestos.find(p => p.id === seleccionados[0] && p.carril === 'Irregular')
        : undefined;
    if (irregular?.vertices) {
      const idPuesto = irregular.id;
      irregular.vertices.forEach((vertice, indice) => {
        const el = document.createElement('div');
        el.title = `Vértice ${indice + 1} de ${referenciaPuesto(idPuesto)}: arrastra para mover, clic derecho para eliminar`;
        Object.assign(el.style, {
          width: '14px', height: '14px', borderRadius: '50%',
          background: '#fff', border: '3px solid #B94B7D',
          boxShadow: '0 1px 5px #0006', cursor: 'grab', zIndex: '2'
        });
        const marker = new Marker({ element: el, draggable: true, anchor: 'center' })
            .setLngLat(vertice).addTo(m);
        const abrirVertice = (x: number, y: number) => abrirMenuContextual({
          x, y, cuadraId: c.id, puestoId: idPuesto, carriles: [], vertice: indice
        });
        let temporizador: number | undefined;
        let toque: {x: number; y: number} | null = null;
        const cancelarToque = () => {
          if (temporizador !== undefined) window.clearTimeout(temporizador);
          temporizador = undefined;
          toque = null;
        };
        const mantenerVertice = (e: TouchEvent) => {
          cancelarToque();
          if (e.touches.length !== 1) return;
          const {clientX: x, clientY: y} = e.touches[0];
          toque = {x, y};
          temporizador = window.setTimeout(() => {
            if (!toque || arrastreRef.current || arrastreIrregularRef.current?.destino) return;
            abrirVertice(toque.x, toque.y);
            ignorarClickContextualRef.current = Date.now() + 1000;
            cancelarToque();
          }, TIEMPO_PULSACION);
        };
        const moverToque = (e: TouchEvent) => {
          if (toque && (e.touches.length !== 1 || Math.hypot(e.touches[0].clientX - toque.x,
              e.touches[0].clientY - toque.y) > TOL_PULSACION)) cancelarToque();
        };
        el.addEventListener('contextmenu', e => {
          e.preventDefault(); e.stopPropagation(); cancelarToque();
          abrirVertice(e.clientX, e.clientY);
        });
        el.addEventListener('touchstart', mantenerVertice, { passive: true });
        el.addEventListener('touchmove', moverToque, { passive: true });
        el.addEventListener('touchend', cancelarToque);
        el.addEventListener('touchcancel', cancelarToque);
        limpiarGestos.push(cancelarToque);
        marker.on('dragstart', () => { cancelarToque(); setMenuContextual(null); });
        marker.on('dragend', () => {
          cancelarToque();
          const actual = proyectoRef.current.cuadras.find(x => x.id === c.id)
              ?.puestos.find(p => p.id === idPuesto);
          if (!actual?.vertices) return;
          const punto = marker.getLngLat();
          const verticesNuevos: Coordenada[] = actual.vertices.map((v, i) =>
              i === indice ? [punto.lng, punto.lat] : v);
          const aplicado = editarVerticesIrregular(c.id, idPuesto, verticesNuevos,
              'Vértice ajustado. Puedes deshacer el cambio.');
          if (!aplicado) marker.setLngLat(actual.vertices[indice]);
        });
        nuevos.push(marker);
      });
    }

    // ---------------------------------------
    // BOTONES + DE CARRILES
    // ---------------------------------------

    const carriles = carrilesDe(c);

    carriles.forEach(
        (carril, indice) => {
          const fHabitual =
              0.14 +
              indice *
              (
                  0.7 /
                  Math.max(
                      1,
                      carriles.length - 1
                  )
              );

          let lugares: { f: number; tramo?: number }[] = [{ f: fHabitual }];
          try {
            const { bloqueos, tramos } = opcionesCarril(proyecto, c, g, carril);
            if (bloqueos.length) {
              // Un botón por tramo utilizable: nunca sobre el irregular.
              lugares = tramos.map((t, i) => ({
                f: (t.desde + t.hasta) / 2, tramo: i + 1
              }));
            }
          } catch {
            // Conservar el botón general si no se pudo calcular la vista previa;
            // la creación seguirá pasando por la validación geométrica.
          }
          lugares.forEach(({ f, tramo }) => {
          const p = puntoMedio(
              seccion(c, g, f)[carril]
          );

          const el =
              document.createElement('button');

          el.type = 'button';
          el.textContent = '+';

          el.title =
              `Agregar en ${nombreCarrilEspacial(proyecto.tianguis,c,carril)}${tramo === undefined ? '' : ` · tramo ${tramo}`}`;
          el.setAttribute('aria-label', el.title);

          Object.assign(
              el.style,
              {
                width: '30px',
                height: '30px',
                borderRadius: '50%',
                border: '2px solid #fff',
                background: COLORES[carril],
                color: '#111',
                fontSize: '22px',
                fontWeight: 'bold',
                lineHeight: '22px',
                cursor: 'pointer',
                boxShadow: '0 2px 6px #0005'
              }
          );

          vincularMenuMarcador(el, (x, y) => abrirMenuContextual({
            x, y, cuadraId: c.id, puestoId: null, carriles: [carril]
          }));

          el.addEventListener(
              'click',
              e => {
                e.preventDefault();
                e.stopPropagation();
                if (Date.now() < ignorarClickContextualRef.current) return;

                agregarPuesto(
                    c.id,
                    carril,
                    tramo === undefined ? undefined : f
                );
              }
          );

          nuevos.push(
              new Marker({
                element: el,
                anchor: 'center'
              })
                  .setLngLat(p)
                  .addTo(m)
          );
          });
        }
    );

    marcadoresRef.current = nuevos;

    return () => {
      limpiarGestos.forEach(fn => fn());
      nuevos.forEach(
          marker => marker.remove()
      );

      if (
          marcadoresRef.current === nuevos
      ) {
        marcadoresRef.current = [];
      }
    };

  }, [
    listo,
    cuadraActual,
    proyecto,
    anchoCalle,
    modo,
    seleccionados
  ]);

  // ------------------------------------------------
  // DIBUJAR PERÍMETRO
  // ------------------------------------------------

  function comenzarPuestoIrregular(id: string) {
    if (!listo || !proyectoRef.current.tianguis || modoRef.current !== 'ninguno' || formularioAbierto ||
        !proyectoRef.current.cuadras.some(c => c.id === id)) return;
    setMenuContextual(null);
    setCuadraId(id);
    setSeleccionados([]);
    cuadraIrregularRef.current = id;
    verticesRef.current = [];
    setVertices([]);
    modoRef.current = 'irregular';
    setModo('irregular');
    mapaRef.current?.getCanvas().style.setProperty('cursor', 'crosshair');
    setMensaje('Marca el contorno del puesto con al menos tres vértices y pulsa «Cerrar puesto».');
  }

  function quitarUltimoVertice() {
    const nuevos = verticesRef.current.slice(0, -1);
    verticesRef.current = nuevos;
    setVertices(nuevos);
    setMensaje(`${nuevos.length} vértices. Continúa el trazado o pulsa «${modoRef.current === 'eje' ? 'Guardar eje' : 'Cerrar puesto'}».`);
  }

  function cerrarPuestoIrregular() {
    const cid = cuadraIrregularRef.current;
    if (modoRef.current !== 'irregular' || !cid ||
        !proyectoRef.current.cuadras.some(c => c.id === cid)) return;
    const verticesNuevos = verticesRef.current.map(v => [...v] as Coordenada);
    const error = validarVerticesIrregulares(verticesNuevos);
    if (error) { setMensaje(error); return; }
    const nuevo: Puesto = {
      id: nuevoUUID(), carril: 'Irregular',
      desde: 0, hasta: 1, vertices: verticesNuevos
    };
    const aplicado = actualizarCuadra(cid, c => ({ ...c, puestos: [...c.puestos, nuevo] }));
    if (!aplicado) return;
    cuadraIrregularRef.current = null;
    verticesRef.current = [];
    setVertices([]);
    modoRef.current = 'ninguno';
    setModo('ninguno');
    setCuadraId(cid);
    setSeleccionados([nuevo.id]);
    mapaRef.current?.getCanvas().style.setProperty('cursor', '');
    setMensaje(`Puesto irregular ${referenciaPuestoActual(proyectoRef.current,nuevo.id)} creado. Arrastra sus vértices para ajustar su forma.`);
  }

  function cambiarEstadoTianguis(id: string, estado: EstadoTianguis) {
    if (!puedeCambiarActivo()) return;
    const t = distribuciones(proyectoRef.current).find(d => d.tianguis.id === id)?.tianguis;
    if (!t || t.estado === estado) return;
    setMenuContextual(null);
    if (cambiarProyecto(p => actualizarEstadoTianguis(p, id, estado), false)) {
      setMensaje(`«${t.nombre}»: ${estado === 'publicado' ? 'Publicado' : 'Borrador'}. Puedes deshacer el cambio.`);
    }
  }

  function comenzarEdicionPerimetro(id: string) {
    if (!puedeCambiarActivo()) return;
    const t = distribuciones(proyectoRef.current).find(d => d.tianguis.id === id)?.tianguis;
    if (!t || t.vertices.length < 3) return;
    if (proyectoRef.current.tianguis?.id !== id) elegirTianguis(id);
    cerrarSelectorTianguis();
    setMenuContextual(null);
    setSeleccionados([]);
    setPerimetroPendiente(null);
    const copia = t.vertices.map((v): Coordenada => [...v]);
    verticesRef.current = copia;
    setVertices(copia);
    modoRef.current = 'editar-perimetro';
    setModo('editar-perimetro');
    setMensaje('Arrastra los nodos. Clic derecho sobre un borde para insertar o sobre un nodo para eliminar. Guarda al terminar.');
  }

  function cambiarVerticesPerimetro(nuevos: Coordenada[]) {
    if (modoRef.current !== 'editar-perimetro') return false;
    const error = validarVerticesIrregulares(nuevos);
    if (error) {
      setMensaje(`Perímetro inválido: ${error.replace('Cerrar puesto', 'Guardar perímetro').replace('del puesto', 'del perímetro')}`);
      return false;
    }
    verticesRef.current = nuevos;
    setVertices(nuevos);
    return true;
  }

  function operarVerticePerimetro(menu: MenuContextual, accion: 'insertar' | 'quitar') {
    setMenuContextual(null);
    if (modoRef.current !== 'editar-perimetro') return;
    const v = verticesRef.current;
    const nuevos = accion === 'quitar' && menu.vertice !== undefined
        ? quitarVerticeIrregular(v, menu.vertice)
        : accion === 'insertar' && menu.insercion
            ? insertarVerticeIrregular(v, menu.insercion.lado, menu.insercion.punto) : null;
    if (!nuevos) { setMensaje('El perímetro debe conservar al menos tres vértices.'); return; }
    if (cambiarVerticesPerimetro(nuevos)) setMensaje(accion === 'insertar' ? 'Vértice agregado.' : 'Vértice eliminado.');
  }

  function guardarEdicionPerimetro() {
    if (modoRef.current !== 'editar-perimetro' || !proyectoRef.current.tianguis) return;
    const v = verticesRef.current;
    if (!cambiarVerticesPerimetro(v)) return;
    cambiarProyecto(p => p.tianguis ? { ...p, tianguis: { ...p.tianguis, vertices: v } } : p, false);
    setMenuContextual(null);
    verticesRef.current = [];
    setVertices([]);
    modoRef.current = 'ninguno';
    setModo('ninguno');
    setMensaje('Perímetro guardado. Los puestos y cuadras conservan su ubicación y asociación.');
  }

  useEffect(() => {
    const m = mapaRef.current;
    if (!listo || !m || modo !== 'editar-perimetro') return;
    const nodos = vertices.map((v, i) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'nodo-perimetro';
      el.title = `Vértice ${i + 1}: arrastrar o abrir opciones`;
      el.setAttribute('aria-label', el.title);
      const marker = new Marker({ element: el, draggable: true, anchor: 'center' }).setLngLat(v).addTo(m);
      const previsualizar = (puntos: Coordenada[]) => {
        const t = proyectoRef.current.tianguis;
        const src = m.getSource('mancha') as GeoJSONSource | undefined;
        if (t && src && puntos.length >= 3) void src.setData(turf.featureCollection([
          turf.feature(poligono(puntos).geometry, { tianguisId: t.id, estado: t.estado })
        ]));
      };
      const proponer = () => {
        const p = marker.getLngLat();
        return verticesRef.current.map((a, j): Coordenada => j === i ? [p.lng, p.lat] : a);
      };
      marker.on('drag', () => {
        if (modoRef.current === 'editar-perimetro') previsualizar(proponer());
      });
      marker.on('dragend', () => {
        if (modoRef.current !== 'editar-perimetro') return;
        if (!cambiarVerticesPerimetro(proponer())) {
          marker.setLngLat(verticesRef.current[i]);
          previsualizar(verticesRef.current);
        }
      });
      el.addEventListener('contextmenu', e => {
        e.preventDefault(); e.stopPropagation();
        setMenuContextual({ x: e.clientX, y: e.clientY, cuadraId: '', puestoId: null,
          carriles: [], perimetro: true, vertice: i });
      });
      // Acceso táctil y por teclado sin depender del botón derecho.
      el.addEventListener('click', e => {
        e.stopPropagation();
        const rect = el.getBoundingClientRect();
        setMenuContextual({ x: rect.right, y: rect.bottom, cuadraId: '', puestoId: null,
          carriles: [], perimetro: true, vertice: i });
      });
      return marker;
    });
    return () => nodos.forEach(n => n.remove());
  }, [listo, modo, vertices]);

  function iniciarEje(id?: string) {
    if (!puedeCambiarActivo() || !proyectoRef.current.tianguis) return;
    const e = ejesDe(proyectoRef.current.tianguis).find(a=>a.id===id);
    if (id && !e) return;
    setMenuContextual(null); setSeleccionados([]); setMostrarEjes(true);
    ejeEdicionRef.current=e?.id ?? null;
    setNombreEje(e?.nombre ?? '');
    const copia=e?.vertices.map((v):Coordenada=>[...v]) ?? [];
    verticesRef.current=copia; setVertices(copia);
    const nuevoModo: ModoDibujo=copia.length>=2?'editar-eje':'eje';
    modoRef.current=nuevoModo; setModo(nuevoModo);
    mapaRef.current?.getCanvas().style.setProperty('cursor','crosshair');
    setMensaje(nuevoModo==='eje'?'Marca el origen y los puntos del recorrido hasta su final.':'Arrastra nodos o pulsa un segmento para insertar otro. Guarda al terminar.');
  }
  function prolongarEje() {
    if (modoRef.current !== 'editar-eje') return;
    setMenuContextual(null);
    modoRef.current='eje'; setModo('eje');
    setMensaje('Marca puntos nuevos desde el extremo final del eje.');
  }
  function guardarEje() {
    if (!['eje','editar-eje'].includes(modoRef.current) || !proyectoRef.current.tianguis) return;
    const v=verticesRef.current;
    const error=validarEje(v); if(error){setMensaje(error);return;}
    const actuales=ejesDe(proyectoRef.current.tianguis);
    const anterior=actuales.find(e=>e.id===ejeEdicionRef.current);
    let n=1; while(actuales.some(e=>e.codigo===codigoEje(n))) n++;
    const eje: EjeComercial={id:anterior?.id ?? crypto.randomUUID(),codigo:anterior?.codigo ?? codigoEje(n),nombre:nombreEje.trim(),vertices:v.map((p):Coordenada=>[...p])};
    cambiarProyecto(p=>p.tianguis?{...p,tianguis:{...p.tianguis,ejes:anterior?actuales.map(e=>e.id===eje.id?eje:e):[...actuales,eje]}}:p,false);
    ejeSeleccionadoRef.current=eje.id; setEjeSeleccionado(eje.id);
    cancelarDibujo(); setMensaje(`Eje ${eje.codigo} guardado. Las cuadras conservan su geometría.`);
  }
  function editarEje(id:string, editar:(e:EjeComercial)=>EjeComercial) {
    if(!puedeCambiarActivo())return;
    cambiarProyecto(p=>p.tianguis?{...p,tianguis:{...p.tianguis,ejes:ejesDe(p.tianguis).map(e=>e.id===id?editar(e):e)}}:p,false);
    setMenuContextual(null);
  }
  function eliminarEje(id:string) {
    if(!puedeCambiarActivo())return;
    const p=proyectoRef.current, lista=ejesDe(p.tianguis);
    if(lista.length<=1 || p.cuadras.some(c=>(c.ejeId??EJE_INICIAL)===id)){setMensaje('Conserva al menos un eje y reasigna las cuadras antes de eliminarlo.');return;}
    if(!window.confirm('¿Eliminar este eje vacío? Puedes deshacerlo.'))return;
    cambiarProyecto(p=>p.tianguis?{...p,tianguis:{...p.tianguis,ejes:ejesDe(p.tianguis).filter(e=>e.id!==id)}}:p,false);
    setMenuContextual(null);
  }
  function modificarVerticesEje(v:Coordenada[]) {
    const error=validarEje(v); if(error){setMensaje(error);return false;}
    verticesRef.current=v; setVertices(v); setMenuContextual(null); return true;
  }
  function operarVerticeEje(menu:MenuContextual, accion:'insertar'|'quitar') {
    if(modoRef.current!=='editar-eje')return;
    const v=verticesRef.current;
    const nuevos=accion==='quitar' && menu.vertice!==undefined && v.length>2?v.filter((_,i)=>i!==menu.vertice):accion==='insertar' && menu.insercion && menu.insercion.lado<v.length-1?insertarVerticeIrregular(v,menu.insercion.lado,menu.insercion.punto):null;
    if(nuevos)modificarVerticesEje(nuevos); else setMensaje('El eje debe conservar al menos dos vértices.');
  }
  useEffect(()=>{
    const m=mapaRef.current;
    if(!listo || !m || modo!=='editar-eje')return;
    const nodos=vertices.map((v,i)=>{
      const el=document.createElement('button'); el.type='button'; el.className='nodo-perimetro'; el.style.borderColor='#2563EB'; el.title=`Vértice ${i+1} del eje`;
      const marker=new Marker({element:el,draggable:true,anchor:'center'}).setLngLat(v).addTo(m);
      const propuesta=()=>{const p=marker.getLngLat();return verticesRef.current.map((a,j):Coordenada=>j===i?[p.lng,p.lat]:a);};
      const vista=(p:Coordenada[])=>{const src=m.getSource('borrador') as GeoJSONSource|undefined;if(src)void src.setData(turf.featureCollection([turf.lineString(p)]));};
      marker.on('drag',()=>vista(propuesta()));
      marker.on('dragend',()=>{if(!modificarVerticesEje(propuesta())){marker.setLngLat(verticesRef.current[i]);vista(verticesRef.current);}});
      const menu=(x:number,y:number)=>setMenuContextual({x,y,cuadraId:'',puestoId:null,carriles:[],ejeId:ejeEdicionRef.current??undefined,verticeEje:true,vertice:i});
      el.addEventListener('contextmenu',e=>{e.preventDefault();e.stopPropagation();menu(e.clientX,e.clientY);});
      el.addEventListener('click',e=>{e.stopPropagation();const r=el.getBoundingClientRect();menu(r.right,r.bottom);});
      return marker;
    });
    return()=>nodos.forEach(n=>n.remove());
  },[listo,modo,vertices]);
  function editarCallesCuadra(c: Cuadra) {
    setMenuContextual(null);
    const calle = window.prompt('Calle de la cuadra', c.calle ?? ejes.find(e => e.id === (c.ejeId ?? EJE_INICIAL))?.nombre ?? '');
    if (calle === null) return;
    const entreInicio = window.prompt('Entre calle inicial', c.entreInicio ?? '');
    if (entreInicio === null) return;
    const entreFin = window.prompt('Y calle final', c.entreFin ?? '');
    if (entreFin === null) return;
    cambiarDatosCuadra(c.id, {calle: calle.trim(), entreInicio: entreInicio.trim(), entreFin: entreFin.trim()});
  }
  function cambiarDatosCuadra(id:string,datos:Partial<Pick<Cuadra,'ejeId'|'calle'|'entreInicio'|'entreFin'>>) {
    if(!puedeCambiarActivo())return;
    cambiarProyecto(p=>({...p,cuadras:p.cuadras.map(c=>c.id===id?{...c,...datos}:c)}),false);
  }

  useEffect(()=>{
    const m=mapaRef.current;
    if(!listo || !m || !mostrarEjes || modo!=='ninguno' || zoom<16)return;
    const etiquetas=proyecto.cuadras.map(c=>{
      const el=document.createElement('span');el.textContent=referencias.get(c.id)?.codigo??c.id;
      Object.assign(el.style,{pointerEvents:'none',font:'600 11px var(--editor-font)',background:'#fffE',color:'#1e3a8a',border:'1px solid #bfdbfe',borderRadius:'3px',padding:'2px 4px'});
      return new Marker({element:el,anchor:'bottom',offset:[0,-8]}).setLngLat(centroCuadra(c)).addTo(m);
    });return()=>etiquetas.forEach(m=>m.remove());
  },[listo,proyecto,modo,mostrarEjes,zoom]);

  function comenzarPerimetro() {
    if (!puedeCambiarActivo()) return;
    setCreandoTianguis(true);
    setMenuContextual(null);
    setSeleccionados([]);
    verticesRef.current = [];
    setVertices([]);

    modoRef.current = 'perimetro';
    setModo('perimetro');

    mapaRef.current
        ?.getCanvas()
        .style.setProperty(
        'cursor',
        'crosshair'
    );

    setMensaje(
        'Marca al menos tres vértices y pulsa ' +
        '«Cerrar perímetro».'
    );
  }

  function cerrarPerimetro() {
    if (
        verticesRef.current.length < 3
    ) {
      return;
    }

    const error = validarVerticesIrregulares(verticesRef.current);
    if (error) { setMensaje(`Perímetro inválido: ${error.replace('Cerrar puesto', 'Cerrar perímetro').replace('del puesto', 'del perímetro')}`); return; }
    setPerimetroPendiente([
      ...verticesRef.current
    ]);

    verticesRef.current = [];
    setVertices([]);

    modoRef.current = 'ninguno';
    setModo('ninguno');

    mapaRef.current
        ?.getCanvas()
        .style.setProperty(
        'cursor',
        ''
    );

    setForm({
      nombre: '',
      descripcion: '',
      dias: [filtroDia === 'todos' ? 'Domingo' : filtroDia],
      apertura: '07:00',
      cierre: '16:00'
    });

    setFormularioAbierto(true);
  }

  // ------------------------------------------------
  // GUARDAR TIANGUIS
  // ------------------------------------------------

  function guardarTianguis() {
    const nombre = form.nombre.trim();

    const v =
        perimetroPendiente ??
        proyecto.tianguis?.vertices;

    if (
        !nombre ||
        !form.dias.length ||
        !form.apertura ||
        !form.cierre ||
        form.apertura >= form.cierre ||
        !v ||
        v.length < 3
    ) {
      setMensaje(
          'Revisa nombre, días, horario y perímetro.'
      );

      return;
    }

    const actual = proyectoRef.current;
    const esNuevo = creandoTianguis;
    if (!esNuevo && !actual.tianguis) return;
    const t: Tianguis = {
      id: esNuevo ? `T${numeroTianguisRef.current + 1}` : actual.tianguis!.id,
      nombre, descripcion: form.descripcion, dias: [...form.dias],
      apertura: form.apertura, cierre: form.cierre, vertices: v,
      estado: esNuevo ? 'borrador' : actual.tianguis!.estado,
      ejes: esNuevo ? [ejeInicial()] : ejesDe(actual.tianguis)
    };
    const aplicado = cambiarProyecto(p => esNuevo ? incorporarDistribucion(p, t) : { ...p, tianguis: t }, false);
    // Guardar los mismos datos al editar es una operación válida sin cambio.
    if (esNuevo && !aplicado) return;
    if (esNuevo) numeroTianguisRef.current++;
    setCreandoTianguis(false);
    setFiltroDia(dia => coincideDia(t, dia) ? dia : 'todos');

    setPerimetroPendiente(null);
    setFormularioAbierto(false);

    const b = turf.bbox(
        poligono(v)
    );

    mapaRef.current?.fitBounds(
        [
          [b[0], b[1]],
          [b[2], b[3]]
        ],
        {
          padding: 80,
          maxZoom: 17.5
        }
    );

    setMensaje(
        `Tianguis «${nombre}» guardado.`
    );
  }

  // ------------------------------------------------
  // DIBUJAR CUADRA
  // ------------------------------------------------

  function comenzarCuadra() {
    if (!proyectoRef.current.tianguis || !puedeCambiarActivo()) return;

    primerPuntoRef.current = null;
    ejeSeleccionadoRef.current = ejeActivo?.id ?? EJE_INICIAL;

    modoRef.current = 'cuadra';
    setModo('cuadra');

    setSeleccionados([]);

    mapaRef.current
        ?.getCanvas()
        .style.setProperty(
        'cursor',
        'crosshair'
    );

    setMensaje(
        'Marca dos esquinas sobre el eje de la calle.'
    );
  }

  function cancelarDibujo() {
    setMenuContextual(null);
    setCreandoTianguis(false);
    ejeEdicionRef.current = null;
    cuadraIrregularRef.current = null;
    modoRef.current = 'ninguno';
    setModo('ninguno');

    verticesRef.current = [];
    setVertices([]);

    primerPuntoRef.current = null;

    mapaRef.current
        ?.getCanvas()
        .style.setProperty(
        'cursor',
        ''
    );

    setMensaje(
        'Dibujo cancelado; se conservaron ' +
        'los datos anteriores.'
    );
  }

  // ------------------------------------------------
  // EDITAR TIANGUIS
  // ------------------------------------------------

  function editarDatos(id = proyectoRef.current.tianguis?.id) {
    if (!puedeCambiarActivo() || !id) return;
    const t = distribuciones(proyectoRef.current).find(d => d.tianguis.id === id)?.tianguis;
    if (!t) return;
    // El formulario existente guarda sobre el tianguis activo. Activarlo
    // antes de abrir evita editar accidentalmente otro tianguis.
    if (id !== proyectoRef.current.tianguis?.id) elegirTianguis(id);
    setMenuContextual(null);
    setCreandoTianguis(false);
    setPerimetroPendiente(null);

    setForm({
      nombre: t.nombre,
      descripcion: t.descripcion,
      dias: [...t.dias],
      apertura: t.apertura,
      cierre: t.cierre
    });

    setFormularioAbierto(true);
  }

  // ------------------------------------------------
  // INTERFAZ
  // ------------------------------------------------

  const estiloOpcionMenu = {
    display: 'block',
    width: '100%',
    padding: '6px 8px',
    margin: 0,
    fontFamily: 'inherit',
    border: 0,
    borderRadius: 4,
    background: 'transparent',
    color: '#222',
    textAlign: 'left' as const,
    cursor: 'pointer',
    fontSize: 13
  };

  const inputStyle = {
    width: '100%',
    padding: 5,
    marginTop: 4,
    boxSizing: 'border-box' as const
  };

  useEffect(() => {
    const contenedor = contenedorRef.current;
    if (!contenedor) return;
    contenedor.inert = moduloAdmin !== 'mapa';
    if (moduloAdmin !== 'mapa') mapaRef.current?.stop();
    return () => { contenedor.inert = false; };
  }, [moduloAdmin]);

  function cambiarModuloAdmin(modulo: ModuloAdmin) {
    if (modoRef.current !== 'ninguno' || formularioAbierto || arrastreRef.current || arrastreIrregularRef.current || grupoRef.current) return;
    setMenuContextual(null);
    cerrarSelectorTianguis();
    moduloAdminRef.current = modulo;
    setModuloAdmin(modulo);
  }

  return (
      <div className="app">
        <div
            ref={contenedorRef}
            className="map-container"
        />

        {moduloAdmin !== 'mapa' && <div className="fondo-modulo-admin" aria-hidden="true" />}
        <aside className={`panel-laboratorio${moduloAdmin !== 'mapa' ? ' panel-catalogo' : ''}`}>
          <h2>Marchantitos</h2>
          <nav className="navegacion-admin" aria-label="Módulos de administración">
            <button type="button" aria-pressed={moduloAdmin === 'mapa'} disabled={modo !== 'ninguno' || formularioAbierto} onClick={() => cambiarModuloAdmin('mapa')}>Mapa</button>
            <button type="button" aria-pressed={moduloAdmin === 'categorias'} disabled={modo !== 'ninguno' || formularioAbierto} onClick={() => cambiarModuloAdmin('categorias')}>Categorías</button>
            <button type="button" aria-pressed={moduloAdmin === 'comerciantes'} disabled={modo !== 'ninguno' || formularioAbierto} onClick={() => cambiarModuloAdmin('comerciantes')}>Comerciantes</button>
          </nav>
          <div hidden={moduloAdmin !== 'mapa'}>
          <p>Editor de tianguis y puestos</p>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" style={{ flex: 1 }}
                title="Deshacer (Ctrl/⌘ + Z)" aria-label="Deshacer"
                disabled={!historial.deshacer || modo !== 'ninguno' || formularioAbierto}
                onClick={() => navegarHistorial('deshacer')}>
              ↶ Deshacer
            </button>
            <button type="button" style={{ flex: 1 }}
                title="Rehacer (Ctrl + Y o Ctrl/⌘ + Shift + Z)" aria-label="Rehacer"
                disabled={!historial.rehacer || modo !== 'ninguno' || formularioAbierto}
                onClick={() => navegarHistorial('rehacer')}>
              ↷ Rehacer
            </button>
          </div>

          <SeccionPanel titulo={`Tianguis (${todosTianguis.length})`} inicial activa={modo === 'perimetro' || modo === 'editar-perimetro'}>
          <label htmlFor="filtro-dia">Visualizar por día</label>
          <select id="filtro-dia" style={inputStyle} value={filtroDia}
              disabled={bloquearCambio} onChange={e => { cerrarSelectorTianguis(); cambiarFiltroDia(e.target.value as FiltroDia); }}>
            <option value="todos">Todos los días</option>
            {DIAS.map(dia => <option key={dia} value={dia}>{dia}</option>)}
          </select>
          <label htmlFor="tianguis-activo">Tianguis activo para edición</label>
          <div ref={selectorTianguisRef}
              onKeyDown={e => {
                if (e.key === 'Escape' && selectorAbierto) {
                  e.preventDefault();
                  e.stopPropagation();
                  cerrarSelectorTianguis(true);
                }
              }}
              onBlur={e => {
                if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) cerrarSelectorTianguis();
              }}>
            <div style={{ display: 'flex', alignItems: 'stretch', gap: 6, marginTop: 5 }}>
              <button type="button" id="tianguis-activo" ref={botonSelectorRef}
                  aria-expanded={selectorAbierto} aria-controls={selectorAbierto ? 'selector-tianguis-resultados' : undefined}
                  disabled={bloquearCambio} onClick={() => {
                    if (selectorAbierto) cerrarSelectorTianguis();
                    else { setMenuContextual(null); setBusquedaTianguis(''); setSelectorAbierto(true); }
                  }}
                  onContextMenu={e => {
                    if (!proyecto.tianguis || bloquearCambio) return;
                    e.preventDefault();
                    abrirMenuTianguis([proyecto.tianguis.id], e.clientX, e.clientY);
                  }}
                  style={{ flex: 1, minWidth: 0, width: 'auto', margin: 0, padding: '5px 8px',
                    display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left',
                    background: '#fff', color: '#222', border: '1px solid #9CA3AF', borderRadius: 6 }}>
                <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                  <strong style={{ display: 'block' }}>{proyecto.tianguis?.nombre ?? 'Sin tianguis activo'}</strong>
                  {proyecto.tianguis && <span style={{ display: 'block', fontSize: 12, color: '#475569', marginTop: 2 }}>
                    {proyecto.tianguis.dias.join(', ')} · {proyecto.tianguis.apertura}–{proyecto.tianguis.cierre}
                  </span>}
                </span>
                <span aria-hidden="true">{selectorAbierto ? '▴' : '▾'}</span>
              </button>
              <button type="button" disabled={bloquearCambio || !proyecto.tianguis}
                  aria-label="Opciones del tianguis activo" title="Opciones del tianguis activo"
                  style={{ width: 36, flexShrink: 0, margin: 0, padding: 4 }}
                  onClick={e => {
                    if (!proyecto.tianguis) return;
                    const r = e.currentTarget.getBoundingClientRect();
                    abrirMenuTianguis([proyecto.tianguis.id], r.left, r.bottom);
                  }}>⋯</button>
            </div>
            {selectorAbierto && <div id="selector-tianguis-resultados"
                style={{ marginTop: 5, padding: 6, border: '1px solid #D1D5DB', borderRadius: 6, background: '#fff' }}>
              <input ref={buscadorTianguisRef} type="search" aria-label="Buscar tianguis" placeholder="Buscar tianguis..."
                  value={busquedaTianguis} onChange={e => setBusquedaTianguis(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && resultadosTianguis.length === 1) {
                      e.preventDefault();
                      elegirTianguis(resultadosTianguis[0].tianguis.id);
                      cerrarSelectorTianguis(true);
                    }
                  }}
                  style={{ ...inputStyle, boxSizing: 'border-box', marginTop: 0, marginBottom: 4 }}/>
              <div style={{ fontSize: 11, color: '#64748B', padding: '3px 5px' }} aria-live="polite">
                {resultadosTianguis.length} de {visibles.length} tianguis
              </div>
              <div style={{ maxHeight: 180, overflowY: 'auto', overscrollBehavior: 'contain' }}>
                <button type="button" disabled={bloquearCambio} onClick={() => { elegirTianguis(null); cerrarSelectorTianguis(true); }}
                    style={{ ...estiloOpcionMenu, background: !proyecto.tianguis ? '#DCEAFE' : 'transparent' }}>
                  {!proyecto.tianguis ? '✓ ' : ''}Sin tianguis activo
                </button>
                {resultadosTianguis.map(({ tianguis: t }) => {
                  const activo = proyecto.tianguis?.id === t.id;
                  return <div key={t.id} style={{ display: 'flex', gap: 4, alignItems: 'center', borderTop: '1px solid #E5E7EB' }}
                      onContextMenu={e => { e.preventDefault(); if (!bloquearCambio) abrirMenuTianguis([t.id], e.clientX, e.clientY); }}>
                    <button type="button" disabled={bloquearCambio} aria-pressed={activo}
                        onClick={() => { elegirTianguis(t.id); cerrarSelectorTianguis(true); }}
                        style={{ ...estiloOpcionMenu, flex: 1, minWidth: 0, width: 'auto', overflowWrap: 'anywhere',
                          background: activo ? '#DCEAFE' : 'transparent' }}>
                      <span style={{ display: 'block' }}>{activo ? '✓ ' : ''}{t.nombre}</span>
                      <span style={{ display: 'block', fontSize: 11, color: '#475569', marginTop: 2 }}>
                        {t.dias.join(', ')} · {t.id} · {t.estado === 'publicado' ? 'Publicado' : 'Borrador'}
                      </span>
                    </button>
                    <button type="button" disabled={bloquearCambio} aria-label={`Opciones de ${t.nombre}`} title="Opciones del tianguis"
                        style={{ width: 32, flexShrink: 0, padding: 4, margin: 0 }}
                        onClick={e => { const r = e.currentTarget.getBoundingClientRect(); abrirMenuTianguis([t.id], r.left, r.bottom); }}>⋯</button>
                  </div>;
                })}
                {!resultadosTianguis.length && <p className="nota" style={{ padding: '3px 6px' }}>No hay coincidencias.</p>}
              </div>
            </div>}
          </div>
          {proyecto.tianguis && <div className="estado-tianguis">
            <label htmlFor="estado-tianguis">Estado</label>
            <select id="estado-tianguis" value={proyecto.tianguis.estado} disabled={bloquearCambio}
                onChange={e => cambiarEstadoTianguis(proyecto.tianguis!.id, e.target.value as EstadoTianguis)}>
              <option value="borrador">Borrador</option>
              <option value="publicado">Publicado</option>
            </select>
          </div>}
          {proyecto.tianguis && modo === 'ninguno' && <button disabled={bloquearCambio}
              onClick={() => comenzarEdicionPerimetro(proyecto.tianguis!.id)}>Editar perímetro</button>}
          <label className="opcion-check">
            <input type="checkbox" checked={mostrarOtros} onChange={e => setMostrarOtros(e.target.checked)} />
            Mostrar otros tianguis como referencia
          </label>
          <button type="button" disabled={!listo || !visibles.length || bloquearCambio}
              onClick={() => { setMostrarOtros(true); encuadrarTianguis(visibles.map(d => d.tianguis)); }}>
            Ver tianguis del filtro en el mapa
          </button>
          <p className="nota">Verde: activo · Gris: referencia<br/>Borrador: trama y borde discontinuo · Publicado: borde continuo.</p>
          <button disabled={bloquearCambio} onClick={comenzarPerimetro}>+ Crear nuevo tianguis</button>
          {!visibles.length && <p className="nota">No hay tianguis para este día.</p>}

          {modo === 'editar-perimetro' && <div className="edicion-perimetro">
            <h4>Editar perímetro · {vertices.length} vértices</h4>
            <p className="nota">Arrastra los nodos. Pulsa un borde para insertar un vértice o un nodo para eliminarlo.</p>
            <button onClick={guardarEdicionPerimetro}>Guardar perímetro</button>
            <button onClick={cancelarDibujo}>Cancelar edición</button>
          </div>}

          {modo === 'perimetro' && (
              <>
                <p className="nota">
                  Vértices: {vertices.length}
                </p>

                <button
                    disabled={vertices.length < 3}
                    onClick={cerrarPerimetro}
                >
                  Cerrar perímetro
                </button>

                <button onClick={cancelarDibujo}>
                  Cancelar
                </button>
              </>
          )}

          </SeccionPanel>
          {proyecto.tianguis && <SeccionPanel titulo="Ejes comerciales" activa={modo === 'eje' || modo === 'editar-eje'}>
            <label htmlFor="eje-activo">Eje activo para nuevas cuadras</label>
            <div style={{display:'flex',gap:5,alignItems:'center'}}>
              <select id="eje-activo" style={{flex:1,minWidth:0}} disabled={bloquearCambio} value={ejeActivo?.id ?? ''} onChange={e=>{ejeSeleccionadoRef.current=e.target.value;setEjeSeleccionado(e.target.value);}}>
                {ejes.map(e=><option key={e.id} value={e.id}>{e.codigo} — {e.nombre || 'Sin nombre'}{e.vertices.length<2?' (sin trazado)':''}</option>)}
              </select>
              <button type="button" title="Opciones del eje" disabled={bloquearCambio || !ejeActivo} style={{width:32,margin:0}} onClick={e=>{if(!ejeActivo)return;const r=e.currentTarget.getBoundingClientRect();setMenuContextual({x:r.left,y:r.bottom,cuadraId:'',puestoId:null,carriles:[],ejeId:ejeActivo.id});}}>⋯</button>
            </div>
            <label className="opcion-check"><input type="checkbox" checked={mostrarEjes} onChange={e=>setMostrarEjes(e.target.checked)}/>Mostrar trazados de ejes</label>
            <p className="nota">Azul: inicio · Naranja: final. {ejeActivo?.vertices.length===0?'Numera provisionalmente hasta trazar el eje.':''}</p>
            {ejeActivo && <button disabled={bloquearCambio} onClick={()=>iniciarEje(ejeActivo.id)}>{ejeActivo.vertices.length>=2?'Editar trazado del eje':'Trazar eje '+ejeActivo.codigo}</button>}
            <button disabled={bloquearCambio} onClick={()=>iniciarEje()}>＋ Crear otro eje</button>
            {(modo==='eje'||modo==='editar-eje') && <div className="edicion-perimetro">
              <h4>{modo==='eje'?'Trazar eje':'Editar eje'}</h4>
              <label>Nombre del eje / calle</label><input style={inputStyle} value={nombreEje} onChange={e=>setNombreEje(e.target.value)} placeholder="Nombre de la calle"/>
              <p className="nota">{vertices.length} vértices. {modo==='eje'?'Marca desde el origen hacia el final.':'Arrastra nodos o pulsa un segmento para insertar un vértice.'}</p>
              {modo==='eje' && <button disabled={!vertices.length} onClick={quitarUltimoVertice}>Quitar último vértice</button>}
              {modo==='editar-eje' && <><button onClick={()=>modificarVerticesEje([...verticesRef.current].reverse())}>Invertir sentido</button><button onClick={prolongarEje}>Prolongar desde el final</button></>}
              <button disabled={vertices.length<2} onClick={guardarEje}>Guardar eje</button><button onClick={cancelarDibujo}>Cancelar</button>
            </div>}
          </SeccionPanel>}
          <SeccionPanel titulo="Cuadras" activa={modo === 'cuadra' || modo === 'irregular'}>

          <button
              disabled={
                  !listo ||
                  !proyecto.tianguis ||
                  modo !== 'ninguno' || formularioAbierto
              }
              onClick={comenzarCuadra}
          >
            + Marcar otra cuadra
          </button>

          {modo === 'cuadra' && (
              <button onClick={cancelarDibujo}>
                Cancelar dibujo
              </button>
          )}

          <div
              style={{
                maxHeight: 145,
                overflowY: 'auto',
                marginTop: 8
              }}
          >
            {[...proyecto.cuadras].sort((a,b)=>referenciaCuadra(a).localeCompare(referenciaCuadra(b),'es',{numeric:true})).map(
                (c) => (
                    <button
                        key={c.id}
                        disabled={modo !== 'ninguno'}
                        onClick={() => {
                          setCuadraId(c.id);
                          setSeleccionados([]);
                        }}
                        style={{
                          background:
                              cuadraId === c.id
                                  ? '#DCEAFE'
                                  : '#F3F4F6'
                        }}
                    >
                      {referenciaCuadra(c)}{referencias.get(c.id)?.fuera?' ⚠':''}
                      {' · '}
                      {c.puestos.length} puestos
                      {' '}
                      {cuadraId === c.id ? '✓' : ''}
                    </button>
                )
            )}
          </div>

          {modo === 'irregular' && (
              <>
                <hr />
                <h4>Dibujar puesto irregular · {cuadraIrregularRef.current}</h4>
                <p className="nota">Marca los vértices en el mapa. Vértices: {vertices.length}</p>
                <button disabled={vertices.length < 3} onClick={cerrarPuestoIrregular}>Cerrar puesto</button>
                <button disabled={!vertices.length} onClick={quitarUltimoVertice}>Quitar último vértice</button>
                <button onClick={cancelarDibujo}>Cancelar dibujo</button>
              </>
          )}

          </SeccionPanel>
          {cuadraActual && modo === 'ninguno' && !formularioAbierto && (
              <>
                <SeccionPanel titulo={`Configuración de ${referenciaCuadra(cuadraActual)}`}>

                <button disabled={modo !== 'ninguno' || formularioAbierto}
                    style={{ color: '#B42318' }} onClick={() => eliminarCuadra(cuadraActual.id)}>
                  Eliminar cuadra completa
                </button>

                <label>Eje de la cuadra</label>
                <select style={inputStyle} value={cuadraActual.ejeId ?? EJE_INICIAL} onChange={e=>cambiarDatosCuadra(cuadraActual.id,{ejeId:e.target.value})}>
                  {ejes.map(e=><option key={e.id} value={e.id}>{e.codigo} — {e.nombre || 'Sin nombre'}</option>)}
                </select>
                {referencias.get(cuadraActual.id)?.fuera && <p className="nota">⚠ Centro de la cuadra más allá de los extremos del eje. Conserva su asociación; amplía el trazado si es necesario.</p>}
                <button onClick={()=>editarCallesCuadra(cuadraActual)}>Editar calle y entrecalles</button>
                {!!(cuadraActual.calle||cuadraActual.entreInicio||cuadraActual.entreFin) && <p className="nota">{cuadraActual.calle} · {cuadraActual.entreInicio} / {cuadraActual.entreFin}</p>}
                <label>
                  Perimetrales:
                  {' '}
                  {Number(cuadraActual.anchoPerimetral.toFixed(3))}
                </label>

                <input
                    type="range"
                    min="0.4"
                    max="3.5"
                    step="0.01"
                    value={cuadraActual.anchoPerimetral}
                    onPointerDown={() => comenzarGrupo('slider')}
                    onChange={e =>
                        actualizarCuadra(
                            cuadraActual.id,
                            c => ({
                              ...c,
                              anchoPerimetral: Number(
                                  e.target.value
                              )
                            })
                        )
                    }
                />

                <label>
                  Centrales:
                  {' '}
                  {cuadraActual.anchoCentral.toFixed(1)}
                  {' por fila'}
                </label>

                <input
                    type="range"
                    min="0.2"
                    max="2"
                    step="0.1"
                    value={cuadraActual.anchoCentral}
                    disabled={cuadraActual.modoCentral === 'ninguna'}
                    onPointerDown={() => comenzarGrupo('slider')}
                    onChange={e =>
                        actualizarCuadra(
                            cuadraActual.id,
                            c => ({
                              ...c,
                              anchoCentral: Number(
                                  e.target.value
                              )
                            })
                        )
                    }
                />

                <button
                    onClick={() =>
                        actualizarCuadra(
                            cuadraActual.id,
                            c => ({
                              ...c,
                              guiasManuales: null
                            })
                        )
                    }
                >
                  Recalcular guías automáticas
                </button>

                <p className="nota">
                  Los círculos verdes y naranjas ajustan las banquetas;
                  los dos azules pequeños ajustan la longitud de las filas centrales.
                </p>

                </SeccionPanel>
                <SeccionPanel titulo="Filas centrales">

                <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input type="radio" name={`modo-${cuadraActual.id}`}
                      checked={cuadraActual.modoCentral === 'ninguna'}
                      onChange={() => cambiarModoCentral('ninguna')} />
                  Sin filas centrales
                </label>

                <label
                    style={{
                      display: 'flex',
                      gap: 8,
                      alignItems: 'center'
                    }}
                >
                  <input
                      type="radio"
                      name={`modo-${cuadraActual.id}`}
                      checked={
                          cuadraActual.modoCentral === 'doble'
                      }
                      onChange={() =>
                          cambiarModoCentral('doble')
                      }
                  />
                  Dos filas centrales
                </label>

                <label
                    style={{
                      display: 'flex',
                      gap: 8,
                      alignItems: 'center'
                    }}
                >
                  <input
                      type="radio"
                      name={`modo-${cuadraActual.id}`}
                      checked={
                          cuadraActual.modoCentral === 'sencilla'
                      }
                      onChange={() =>
                          cambiarModoCentral('sencilla')
                      }
                  />
                  Fila central sencilla (ancho completo)
                </label>

                </SeccionPanel>
                <SeccionPanel titulo="Agregar puestos">
                <button disabled={!listo || modo !== 'ninguno' || formularioAbierto}
                    onClick={() => comenzarPuestoIrregular(cuadraActual.id)}>
                  + Dibujar puesto irregular
                </button>

                {carrilesConfigurados(cuadraActual).map(
                    carril => (
                        <div
                            key={carril}
                            style={{
                              display: 'flex',
                              gap: 8,
                              alignItems: 'center',
                              marginBottom: 5
                            }}
                        >
                  <span
                      style={{
                        width: 12,
                        height: 12,
                        borderRadius: 2,
                        background: COLORES[carril],
                        opacity: carrilesDe(cuadraActual).includes(carril) ? 1 : 0.35,
                        flexShrink: 0
                      }}
                  />

                          <span
                              style={{
                                flex: 1,
                                fontSize: 12
                              }}
                          >
                    {nombreCarrilEspacial(proyecto.tianguis,cuadraActual,carril)}
                            {!carrilesDe(cuadraActual).includes(carril) && ' (eliminado)'}
                  </span>

                          {carrilesDe(cuadraActual).includes(carril) ? (
                              <button
                                  style={{ width: 35, margin: 0, padding: 5 }}
                                  onClick={() => agregarPuesto(cuadraActual.id, carril)}
                              >
                                +
                              </button>
                          ) : (
                              <button
                                  style={{ width: 'auto', margin: 0, padding: 5 }}
                                  onClick={() => restaurarCarril(cuadraActual.id, carril)}
                              >
                                Restaurar
                              </button>
                          )}
                        </div>
                    )
                )}

                </SeccionPanel>
                <SeccionPanel titulo="Selección y fusión">
                <p className="nota">Referencias espaciales calculadas según eje, cuadra y carril. A/B indican izquierda/derecha en el sentido del eje; los códigos pueden cambiar sin modificar el UUID.</p>
                {referencias.get(cuadraActual.id)?.provisional && <p className="nota">Numeración provisional: traza el eje para definir su sentido.</p>}

                <p className="nota">
                  Clic derecho o pulsación prolongada sobre un puesto o carril
                  para abrir las opciones de edición.
                </p>

                <p className="nota">
                  Clic para seleccionar uno.
                  Ctrl (Windows) o ⌘ Cmd (Mac)
                  + clic para agregar o quitar otros.
                </p>

                <label className="opcion-check">
                  <input
                      type="checkbox"
                      checked={seleccionMultiple}
                      onChange={e =>
                          setSeleccionMultiple(e.target.checked)
                      }
                  />
                  Selección múltiple sin teclado
                  (útil en móvil)
                </label>

                <p className="nota">
                  Seleccionados:
                  {' '}
                  <strong>{seleccionados.length}</strong>
                </p>

                <div
                    style={{
                      maxHeight: 190,
                      overflowY: 'auto'
                    }}
                >
                  {[...cuadraActual.puestos].sort((a,b)=>referenciaPuesto(a.id).localeCompare(referenciaPuesto(b.id),'es',{numeric:true})).map(
                      p => (
                          <button
                              key={p.id}
                              title={`UUID interno: ${p.id}`}
                              onClick={e =>
                                  seleccionarRef.current(
                                      p.id,
                                      cuadraActual.id,
                                      e.ctrlKey ||
                                      e.metaKey ||
                                      seleccionMultiple
                                  )
                              }
                              style={{
                                background:
                                    seleccionados.includes(p.id)
                                        ? '#DCEAFE'
                                        : '#F3F4F6'
                              }}
                          >
                            {seleccionados.includes(p.id)
                                ? '✓ '
                                : ''}
                            {referenciaPuesto(p.id)} · {nombreCarrilEspacial(proyecto.tianguis,cuadraActual,p.carril)}
                            {p.partes ? ' (fusionado)' : ''}
                          </button>
                      )
                  )}
                </div>

                {seleccionados.length >= 2 && (
                    <>
                      <p
                          className="nota"
                          style={{
                            color: comprobacion.valido
                                ? '#166534'
                                : '#B42318'
                          }}
                      >
                        {comprobacion.valido
                            ? 'Los puestos forman una zona ' +
                            'continua y se pueden fusionar.'
                            : comprobacion.razon}
                      </p>

                      <button
                          disabled={!comprobacion.valido}
                          onClick={fusionarSeleccionados}
                      >
                        Fusionar {seleccionados.length} puestos
                      </button>
                    </>
                )}

                {seleccionados.length === 1 &&
                    puestosElegidos[0]?.partes && (
                        <button onClick={separarFusionado}>
                          Separar puesto fusionado
                        </button>
                    )}

                {!!seleccionados.length && (
                    <>
                      <button
                          onClick={() =>
                              setSeleccionados([])
                          }
                      >
                        Limpiar selección
                      </button>

                      <button
                          style={{
                            color: '#B42318'
                          }}
                          onClick={eliminarSeleccionados}
                      >
                        − Eliminar
                        {' '}
                        {seleccionados.length === 1
                            ? 'puesto'
                            : `${seleccionados.length} puestos`}
                        {' (dejar hueco)'}
                      </button>
                    </>
                )}

                {seleccionados.length === 1 && puestosElegidos[0]?.carril === 'Irregular' && (
                    <p className="nota">Arrastra el interior del puesto seleccionado para moverlo completo.
                      Arrastra los vértices rosas para modificar su forma. Clic derecho sobre un vértice para eliminarlo
                      o sobre un borde para insertar uno nuevo.</p>
                )}

                <p className="nota">
                  Las divisiones blancas entre
                  dos puestos simples se pueden
                  arrastrar directamente.
                  Para modificar divisiones dentro
                  de un puesto fusionado,
                  primero sepáralo.
                </p>
                </SeccionPanel>
              </>
          )}
          <SeccionPanel titulo="Vista del mapa">
          <label htmlFor="modo-color-puestos">Color de los puestos</label>
          <select id="modo-color-puestos" style={inputStyle} value={modoColor} onChange={e => setModoColor(e.target.value as ModoColorPuestos)}>
            <option value="categorias">Por categoría comercial</option>
            <option value="carriles">Por carril (edición)</option>
          </select>
          {modoColor === 'categorias' && <p className="leyenda-neutra"><span className="catalogo-muestra" style={{backgroundColor: COLOR_SIN_CATEGORIA}}/>Sin categoría</p>}
          <p className="leyenda-neutra"><span className="catalogo-muestra muestra-inactiva"/>Puesto inactivo</p>


          <label>Pitch: {pitch}°</label>

          <input
              type="range"
              min="0"
              max="60"
              value={pitch}
              onChange={e =>
                  setPitch(Number(e.target.value))
              }
          />

          <label>Bearing: {bearing}°</label>

          <input
              type="range"
              min="-180"
              max="180"
              value={bearing}
              onChange={e =>
                  setBearing(Number(e.target.value))
              }
          />

          <p className="dato-zoom">
            Zoom: {zoom}
          </p>

          <label className="opcion-check">
            <input
                type="checkbox"
                checked={zoomProporcional}
                onChange={e =>
                    setZoomProporcional(
                        e.target.checked
                    )
                }
            />
            Zoom proporcional
          </label>

          <label>
            Ancho visual:
            {' '}
            {anchoCalle.toFixed(2)}×
          </label>

          <input
              type="range"
              min="1"
              max="3"
              step="0.25"
              value={anchoCalle}
              disabled={!zoomProporcional || modo !== 'ninguno' || !proyecto.tianguis || formularioAbierto}
              onPointerDown={() => comenzarGrupo('slider')}
              onChange={e => {
                const ancho = Number(e.target.value);
                cambiarProyecto(p => ({ ...p, anchoVisual: ancho }));
              }}
          />

          </SeccionPanel>
          <p className="nota">
            Guardado local automático.
          </p>

          <p className="mensaje">
            {mensaje}
          </p>
          </div>
          <div hidden={moduloAdmin !== 'categorias'}><CatalogoCategorias inicial={catalogoInicial} categorias={categorias} setCategorias={setCategorias} enUso={id=>catalogoReferenciado('categoriaId',id)}/></div>
          <div hidden={moduloAdmin !== 'comerciantes'}><CatalogoComerciantes inicial={comerciantesInicial} registro={registroComerciantes} setRegistro={setRegistroComerciantes} asignaciones={asignaciones} enUso={id=>catalogoReferenciado('comercianteId',id)}/></div>
        </aside>

        {/* MENÚ CONTEXTUAL DEL EDITOR */}
        {menuContextual && ((menuContextual.verticeEje && (modo==='editar-eje' || modo==='eje')) || (!!menuContextual.ejeId && modo==='ninguno') || (menuContextual.perimetro && modo === 'editar-perimetro') || !!menuContextual.tianguisIds?.length || cuadraActual?.id === menuContextual.cuadraId) && (
            <div
                ref={menuRef}
                className="menu-contextual-editor"
                tabIndex={-1}
                role="group"
                aria-label="Opciones de edición del mapa"
                onContextMenu={e => e.preventDefault()}
                style={{
                  position: 'fixed',
                  left: menuContextual.x,
                  top: menuContextual.y,
                  zIndex: 90,
                  width: 250,
                  maxWidth: 'calc(100vw - 16px)',
                  maxHeight: 'calc(100vh - 16px)',
                  overflowY: 'auto',
                  boxSizing: 'border-box',
                  padding: 6,
                  background: '#fff',
                  color: '#222',
                  border: '1px solid #D1D5DB',
                  borderRadius: 12,
                  boxShadow: '0 8px 28px #152b2522',
                  fontSize: 13,
                  fontFamily: 'var(--editor-font)',
                  outline: 'none'
                }}
            >
              {menuContextual.verticeEje ? (<>
                <div style={{padding:'5px 8px',fontWeight:600}}>{modo==='eje'?'Trazando eje':'Editando eje'}{nombreEje.trim() ? ` · ${nombreEje.trim()}` : ''}</div>
                {menuContextual.vertice!==undefined && <button style={estiloOpcionMenu} disabled={vertices.length<=2} onClick={()=>operarVerticeEje(menuContextual,'quitar')}>Eliminar vértice</button>}
                {menuContextual.insercion && <button style={estiloOpcionMenu} onClick={()=>operarVerticeEje(menuContextual,'insertar')}>Insertar vértice</button>}
                {modo==='editar-eje' && <>
                  <button style={estiloOpcionMenu} onClick={()=>modificarVerticesEje([...verticesRef.current].reverse())}>Invertir sentido</button>
                  <button style={estiloOpcionMenu} onClick={prolongarEje}>Prolongar desde el final</button>
                </>}
                {modo==='eje' && <button style={estiloOpcionMenu} disabled={!vertices.length} onClick={()=>{quitarUltimoVertice();setMenuContextual(null);}}>Quitar último vértice</button>}
                <hr style={{border:0,borderTop:'1px solid #E5E7EB'}} />
                <button style={{...estiloOpcionMenu,color:'#16876B',fontWeight:600}} disabled={vertices.length<2} onClick={guardarEje}>Guardar eje</button>
                <button style={estiloOpcionMenu} onClick={cancelarDibujo}>Cancelar edición</button>
              </>) : menuContextual.ejeId ? (()=>{
                const eje=ejes.find(e=>e.id===menuContextual.ejeId); if(!eje)return null;
                return <><div style={{padding:'5px 8px',fontWeight:600}}>Eje {eje.codigo} · {eje.nombre || 'Sin nombre'}</div>
                  <button style={estiloOpcionMenu} onClick={()=>{const n=window.prompt('Nombre del eje',eje.nombre);if(n!==null)editarEje(eje.id,e=>({...e,nombre:n.trim()}));}}>Editar nombre</button>
                  <button style={estiloOpcionMenu} onClick={()=>iniciarEje(eje.id)}>{eje.vertices.length>=2?'Editar trazado':'Trazar eje'}</button>
                  <button style={estiloOpcionMenu} disabled={eje.vertices.length<2} onClick={()=>editarEje(eje.id,e=>({...e,vertices:[...e.vertices].reverse()}))}>Invertir sentido</button>
                  <button style={{...estiloOpcionMenu,color:'#B42318'}} disabled={ejes.length<=1||proyecto.cuadras.some(c=>(c.ejeId??EJE_INICIAL)===eje.id)} onClick={()=>eliminarEje(eje.id)}>Eliminar eje vacío</button>
                </>;
              })() : menuContextual.perimetro ? (<>
                <div style={{ padding: '5px 8px', fontWeight: 600, color: '#475569' }}>
                  {menuContextual.vertice !== undefined ? `Vértice ${menuContextual.vertice + 1} del perímetro` : 'Borde del perímetro'}
                </div>
                {menuContextual.vertice !== undefined && <button style={{ ...estiloOpcionMenu, color: '#B42318' }}
                    disabled={vertices.length <= 3} onClick={() => operarVerticePerimetro(menuContextual, 'quitar')}>
                  Eliminar vértice{vertices.length <= 3 ? ' (mínimo 3)' : ''}
                </button>}
                {menuContextual.insercion && <button style={estiloOpcionMenu}
                    onClick={() => operarVerticePerimetro(menuContextual, 'insertar')}>Insertar vértice en este borde</button>}
              </>) : menuContextual.tianguisIds ? (
                <>
                  {menuContextual.tianguisIds.length > 1 && <div style={{ padding: '7px 9px', color: '#475569', fontWeight: 600 }}>Tianguis coincidentes</div>}
                  {menuContextual.tianguisIds.map(id => {
                    const t = todosTianguis.find(d => d.tianguis.id === id)?.tianguis;
                    if (!t) return null;
                    const activo = proyecto.tianguis?.id === id;
                    return <div key={id} style={{ borderBottom: '1px solid #E5E7EB', paddingBottom: 4 }}>
                      <div style={{ padding: '7px 9px', fontWeight: 600, color: '#475569' }}>{t.nombre}{activo ? ' · Activo' : ''}</div>
                      <div style={{ padding: '0 9px 5px', fontSize: 12, color: '#64748B' }}>{t.dias.join(', ')} · {t.apertura}–{t.cierre} · {t.estado === 'publicado' ? 'Publicado' : 'Borrador'}</div>
                      {!activo && <button style={estiloOpcionMenu} disabled={bloquearCambio}
                          onClick={() => { setMenuContextual(null); elegirTianguis(id); }}>Seleccionar como tianguis activo</button>}
                      <button style={estiloOpcionMenu} disabled={bloquearCambio} onClick={() => editarDatos(id)}>Editar datos del tianguis</button>
                      <button style={estiloOpcionMenu} disabled={bloquearCambio} onClick={() => comenzarEdicionPerimetro(id)}>Editar perímetro</button>
                      <div style={{ padding: '5px 8px 2px', color: '#64748B', fontSize: 11 }}>Estado del tianguis</div>
                      {(['borrador', 'publicado'] as const).map(estado => <button key={estado} style={estiloOpcionMenu}
                          disabled={bloquearCambio || t.estado === estado} onClick={() => cambiarEstadoTianguis(id, estado)}>
                        {t.estado === estado ? '✓ ' : ''}{estado === 'publicado' ? 'Publicado' : 'Borrador'}
                      </button>)}
                      <button style={estiloOpcionMenu} disabled={bloquearCambio} onClick={() => {
                        setMenuContextual(null);
                        if (!activo) setMostrarOtros(true);
                        encuadrarTianguis([t]);
                      }}>Centrar en el mapa</button>
                      <button style={{ ...estiloOpcionMenu, color: '#B42318' }} disabled={bloquearCambio} onClick={() => eliminarTianguis(id)}>Eliminar tianguis completo</button>
                    </div>;
                  })}
                </>
              ) : cuadraActual ? (<>
              <div style={{ padding: '7px 9px', fontWeight: 600, color: '#475569' }}>
                {menuContextual.vertice !== undefined
                    ? `Vértice ${menuContextual.vertice + 1} · ${referenciaPuestoCorta(menuContextual.puestoId ?? '')}`
                    : menuContextual.puestoId
                    ? (seleccionados.length > 1
                        ? `${seleccionados.length} puestos seleccionados`
                        : `Puesto ${referenciaPuestoCorta(menuContextual.puestoId)}`)
                    : (menuContextual.carriles.map(c=>nombreCarrilEspacial(proyecto.tianguis,cuadraActual,c)).join(' / ') || 'Cuadra')}
                {!menuContextual.puestoId && <> · {referenciaCuadra(cuadraActual)}</>}
              </div>

              {menuContextual.vertice !== undefined ? (
                  <>
                    <button style={{ ...estiloOpcionMenu, color: '#B42318',
                      opacity: (puestosElegidos[0]?.vertices?.length ?? 0) > 3 ? 1 : 0.45 }}
                        disabled={(puestosElegidos[0]?.vertices?.length ?? 0) <= 3}
                        title={(puestosElegidos[0]?.vertices?.length ?? 0) <= 3 ? 'Mínimo tres vértices' : undefined}
                        onClick={() => aplicarEdicionVertice(menuContextual, 'quitar')}>
                      Eliminar vértice
                    </button>
                    {(puestosElegidos[0]?.vertices?.length ?? 0) <= 3 &&
                        <div style={{ padding: '4px 9px', color: '#64748b', fontSize: 12 }}>Mínimo tres vértices.</div>}
                  </>
              ) : (<>
              {menuContextual.puestoId ? (<>
              {seleccionados.length === 1 && <button style={estiloOpcionMenu} onClick={() => {
                setFocoComerciante(false); setFichaPuestoId(menuContextual.puestoId); setMenuContextual(null);
              }}>Ficha del puesto</button>}
              {seleccionados.length === 1 && puestosElegidos[0] && <button style={estiloOpcionMenu} onClick={()=>{setFocoComerciante(true); setFichaPuestoId(menuContextual.puestoId); setMenuContextual(null);}}>{puestosElegidos[0].comercianteId?'Cambiar comerciante':'Asignar comerciante'}</button>}
              {seleccionados.length === 1 && puestosElegidos[0] && <button style={estiloOpcionMenu} onClick={()=>alternarPuesto(menuContextual.cuadraId, puestosElegidos[0].id)}>{puestoActivo(puestosElegidos[0])?'Desactivar puesto':'Activar puesto'}</button>}
              {menuContextual.insercion && seleccionados.length === 1 && puestosElegidos[0]?.carril === 'Irregular' && (
                  <button style={estiloOpcionMenu}
                      onClick={() => aplicarEdicionVertice(menuContextual, 'insertar')}>
                    Insertar vértice en este borde
                  </button>
              )}
              {menuContextual.puestoId && seleccionados.length >= 2 && (
                  <button
                      disabled={!comprobacion.valido}
                      title={comprobacion.razon}
                      style={{ ...estiloOpcionMenu, opacity: comprobacion.valido ? 1 : 0.45,
                        cursor: comprobacion.valido ? 'pointer' : 'not-allowed' }}
                      onClick={() => { setMenuContextual(null); fusionarSeleccionados(); }}
                  >Fusionar {seleccionados.length} puestos</button>
              )}
              {menuContextual.puestoId && seleccionados.length === 1 && puestosElegidos[0]?.partes && (
                  <button style={estiloOpcionMenu}
                      onClick={() => { setMenuContextual(null); separarFusionado(); }}>
                    Separar puesto fusionado
                  </button>
              )}
              {menuContextual.puestoId && seleccionados.length > 0 && (
                  <button style={{ ...estiloOpcionMenu, color: '#B42318' }}
                      onClick={() => { setMenuContextual(null); eliminarSeleccionados(); }}>
                    Eliminar {seleccionados.length === 1 ? 'puesto' : `${seleccionados.length} puestos`}
                  </button>
              )}
              </>) : menuContextual.carriles.length > 0 ? (<>
              {menuContextual.carriles.map(carril => (
                  <div key={carril}>
                    <button style={estiloOpcionMenu}
                        onClick={() => {
                          agregarPuesto(menuContextual.cuadraId, carril);
                          setMenuContextual(null);
                        }}>
                      Agregar puesto · {nombreCarrilEspacial(proyecto.tianguis,cuadraActual,carril)}
                    </button>
                    <button style={{ ...estiloOpcionMenu, color: '#B42318' }}
                        onClick={() => eliminarCarril(menuContextual.cuadraId, carril)}>
                      Eliminar carril · {nombreCarrilEspacial(proyecto.tianguis,cuadraActual,carril)}
                    </button>
                  </div>
              ))}
              </>) : (<>
              <button style={estiloOpcionMenu} onClick={() => editarCallesCuadra(cuadraActual)}>Editar calle y entrecalles</button>
              <label style={{display:'block',padding:'4px 8px',color:'#475569'}}>Cambiar de eje comercial</label>
              <select style={{width:'100%',padding:5,boxSizing:'border-box'}} value={cuadraActual.ejeId ?? EJE_INICIAL}
                  onChange={e=>{cambiarDatosCuadra(cuadraActual.id,{ejeId:e.target.value});setMenuContextual(null);}}>
                {ejes.map(e=><option key={e.id} value={e.id}>{e.codigo} — {e.nombre || 'Sin nombre'}</option>)}
              </select>
              <button style={estiloOpcionMenu}
                  onClick={() => comenzarPuestoIrregular(menuContextual.cuadraId)}>
                Dibujar puesto irregular
              </button>
              <button style={{ ...estiloOpcionMenu, color: '#B42318' }}
                  onClick={() => eliminarCuadra(menuContextual.cuadraId)}>
                Eliminar cuadra completa
              </button>
              </>)}
              </>)}
              </>) : null}
              <hr style={{ border: 0, borderTop: '1px solid #E5E7EB' }} />
              <button style={estiloOpcionMenu} onClick={() => setMenuContextual(null)}>
                Cerrar menú
              </button>
            </div>
        )}

        {/* FICHA DEL PUESTO: información espacial, ampliable con los catálogos comerciales. */}
        {puestoFicha && cuadraFicha && (
          <dialog className="ficha-puesto-dialog" ref={fichaDialogRef} aria-labelledby="titulo-ficha-puesto"
              onClose={() => setFichaPuestoId(null)}
              style={{padding: 0, width: 440, maxWidth: 'calc(100vw - 32px)', maxHeight: 'calc(100vh - 32px)',
                border: '1px solid #D1D5DB', borderRadius: 10, boxShadow: '0 12px 36px #0003',
                background: '#fff', color: '#222', fontFamily: 'var(--editor-font)', fontSize: 14}}>
            <div style={{padding: 18}}>
              <div style={{display: 'flex', alignItems: 'start', justifyContent: 'space-between', gap: 12}}>
                <div>
                  <h2 id="titulo-ficha-puesto" style={{margin: '0 0 5px', fontSize: 18}}>Ficha del puesto</h2>
                  <div style={{fontWeight: 600, color: '#1e3a8a', overflowWrap: 'anywhere'}}>{referenciaPuesto(puestoFicha.id)}</div>
                </div>
                <button type="button" aria-label="Cerrar ficha" onClick={() => fichaDialogRef.current?.close()}
                    style={{...estiloOpcionMenu, width: 'auto', fontSize: 20, lineHeight: 1}}>×</button>
              </div>
              <hr style={{border: 0, borderTop: '1px solid #E5E7EB', margin: '14px 0'}} />
              <h3 style={{margin: '0 0 12px', fontSize: 14}}>Ubicación</h3>
              <dl style={{display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '12px 16px', margin: 0}}>
                {[
                  ['Tianguis', proyecto.tianguis?.nombre || 'Sin nombre'],
                  ['Eje', ejeFicha ? `${ejeFicha.codigo}${ejeFicha.nombre ? ` — ${ejeFicha.nombre}` : ''}` : 'Sin eje'],
                  ['Cuadra', referenciaCuadra(cuadraFicha)],
                  ['Carril', nombreCarrilEspacial(proyecto.tianguis, cuadraFicha, puestoFicha.carril)],
                  ['Calle', cuadraFicha.calle || ejeFicha?.nombre || 'Sin registrar'],
                  ['Entrecalles', [cuadraFicha.entreInicio, cuadraFicha.entreFin].filter(Boolean).join(' / ') || 'Sin registrar'],
                  ['Estado', puestoActivo(puestoFicha) ? 'Activo' : 'Inactivo'],
                  ['Tipo de puesto', puestoFicha.carril === 'Irregular' ? 'Irregular' : puestoFicha.partes?.length ? 'Fusionado' : 'Regular'],
                ].map(([etiqueta, valor]) => <div key={etiqueta} style={{minWidth: 0}}>
                  <dt style={{fontSize: 11, color: '#64748B', marginBottom: 3}}>{etiqueta}</dt>
                  <dd style={{margin: 0, overflowWrap: 'anywhere'}}>{valor}</dd>
                </div>)}
              </dl>
              <hr style={{border: 0, borderTop: '1px solid #E5E7EB', margin: '14px 0'}} />
              <details style={{fontSize: 12, color: '#64748B'}}>
                <summary style={{cursor: 'pointer'}}>Identificador interno</summary>
                <div style={{overflowWrap: 'anywhere', userSelect: 'text', marginTop: 7}}>{puestoFicha.id}</div>
              </details>
              {proyecto.tianguis && <FormularioComercialPuesto key={puestoFicha.id} puesto={puestoFicha} tianguis={proyecto.tianguis}
                categorias={categorias} comerciantes={registroComerciantes.datos} errorCatalogos={!!(catalogoInicial.error || comerciantesInicial.error)}
                guardar={datos=>{if(!guardarDatosPuesto(cuadraFicha.id,puestoFicha.id,datos))return false; fichaDialogRef.current?.close(); return true;}}
                cancelar={()=>fichaDialogRef.current?.close()}/> }
            </div>
          </dialog>
        )}

        {/* FORMULARIO DEL TIANGUIS */}

        {formularioAbierto && (
            <div
                style={{
                  position: 'fixed',
                  inset: 0,
                  zIndex: 100,
                  background: '#0008',
                  display: 'flex',
                  justifyContent: 'center',
                  alignItems: 'center',
                  padding: 16
                }}
            >
              <div
                  style={{
                    width: 'min(450px, 100%)',
                    maxHeight: '90vh',
                    overflowY: 'auto',
                    padding: 24,
                    borderRadius: 14,
                    background: '#fff',
                    color: '#222'
                  }}
              >
                <h2>
                  {creandoTianguis ? 'Crear tianguis' : 'Editar tianguis'}
                </h2>

                <label>Nombre</label>

                <input
                    style={inputStyle}
                    value={form.nombre}
                    autoFocus
                    placeholder="Ej. Tianguis Monte Carmelo"
                    onChange={e =>
                        setForm(f => ({
                          ...f,
                          nombre: e.target.value
                        }))
                    }
                />

                <label
                    style={{
                      display: 'block',
                      marginTop: 14
                    }}
                >
                  Días de instalación
                </label>

                <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 8,
                      marginTop: 8
                    }}
                >
                  {DIAS.map(dia => (
                      <label
                          key={dia}
                          style={{
                            fontSize: 13,
                            display: 'flex',
                            gap: 4,
                            alignItems: 'center'
                          }}
                      >
                        <input
                            type="checkbox"
                            checked={
                              form.dias.includes(dia)
                            }
                            onChange={e =>
                                setForm(f => ({
                                  ...f,
                                  dias: e.target.checked
                                      ? [...f.dias, dia]
                                      : f.dias.filter(
                                          x => x !== dia
                                      )
                                }))
                            }
                        />
                        {dia}
                      </label>
                  ))}
                </div>

                <div
                    style={{
                      display: 'flex',
                      gap: 12,
                      marginTop: 14
                    }}
                >
                  <div style={{ flex: 1 }}>
                    <label>Abre</label>

                    <input
                        type="time"
                        style={inputStyle}
                        value={form.apertura}
                        onChange={e =>
                            setForm(f => ({
                              ...f,
                              apertura: e.target.value
                            }))
                        }
                    />
                  </div>

                  <div style={{ flex: 1 }}>
                    <label>Cierra</label>

                    <input
                        type="time"
                        style={inputStyle}
                        value={form.cierre}
                        onChange={e =>
                            setForm(f => ({
                              ...f,
                              cierre: e.target.value
                            }))
                        }
                    />
                  </div>
                </div>

                <label
                    style={{
                      display: 'block',
                      marginTop: 14
                    }}
                >
                  Descripción (opcional)
                </label>

                <textarea
                    rows={3}
                    style={inputStyle}
                    value={form.descripcion}
                    onChange={e =>
                        setForm(f => ({
                          ...f,
                          descripcion: e.target.value
                        }))
                    }
                />

                <button
                    style={{
                      padding: 10,
                      marginRight: 8
                    }}
                    onClick={guardarTianguis}
                >
                  Guardar tianguis
                </button>

                <button
                    style={{ padding: 10 }}
                    onClick={() => {
                      setFormularioAbierto(false);
                      setPerimetroPendiente(null);
                      setCreandoTianguis(false);
                    }}
                >
                  Cancelar
                </button>

                <p
                    style={{
                      fontSize: 12,
                      color: '#B42318'
                    }}
                >
                  {!form.nombre.trim()
                      ? 'Escribe un nombre. '
                      : ''}

                  {!form.dias.length
                      ? 'Selecciona al menos un día. '
                      : ''}

                  {form.apertura >= form.cierre
                      ? 'Revisa el horario.'
                      : ''}
                </p>
              </div>
            </div>
        )}
      </div>
  );
}

export default App;
