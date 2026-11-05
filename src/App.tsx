
import { useEffect, useMemo, useRef, useState } from 'react';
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
type ModoDibujo = 'ninguno' | 'perimetro' | 'cuadra';
type ModoCentral = 'doble' | 'sencilla';

type CarrilBase =
    | 'Perimetral A'
    | 'Central A'
    | 'Central B'
    | 'Central sencilla'
    | 'Perimetral B';

type Carril = CarrilBase | 'Central fusionado';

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
};

type Cuadra = {
  id: string;
  tramo: Tramo;
  tipoCalle: TipoCalle;
  recorte: number;
  anchoPerimetral: number;
  anchoCentral: number;
  guiasManuales: Guias | null;
  modoCentral: ModoCentral;
  puestos: Puesto[];
};

type Tianguis = {
  id: string;
  nombre: string;
  descripcion: string;
  dias: string[];
  apertura: string;
  cierre: string;
  vertices: Coordenada[];
};

type Proyecto = {
  tianguis: Tianguis | null;
  cuadras: Cuadra[];
};

type Arrastre = {
  cuadraId: string;
  anteriorId: string;
  siguienteId: string;
  carril: CarrilBase;
};

const ALMACEN = 'marchantitos-editor-v2';
const TOL = 0.00001;

const DIAS = [
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
  'Domingo'
];

const COLORES: Record<Carril, string> = {
  'Perimetral A': '#55B894',
  'Central A': '#628FCF',
  'Central B': '#957CC6',
  'Central sencilla': '#658DBB',
  'Central fusionado': '#397EAF',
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

function cargarProyecto(): Proyecto {
  try {
    const raw = localStorage.getItem(ALMACEN);

    if (!raw) {
      return {
        tianguis: null,
        cuadras: []
      };
    }

    const dato = JSON.parse(raw) as Proyecto;

    if (!dato || !Array.isArray(dato.cuadras)) {
      throw new Error('Formato inválido');
    }

    return {
      tianguis: dato.tianguis ?? null,

      cuadras: dato.cuadras.map(c => ({
        ...c,

        modoCentral:
            c.modoCentral === 'sencilla'
                ? 'sencilla'
                : 'doble',

        guiasManuales: c.guiasManuales ?? null,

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
  return interpolar(l, 0.5);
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

function seccion(
    g: Guias,
    f: number,
    per: number,
    central: number
): Record<Carril, Linea> {
  const a = interpolar(g.a, f);
  const b = interpolar(g.b, f);

  const rumbo = turf.bearing(
      turf.point(a),
      turf.point(b)
  );

  const total = turf.distance(
      turf.point(a),
      turf.point(b),
      { units: 'meters' }
  );

  const mitad = total / 2;

  const semiCentral = Math.min(
      central,
      total * 0.35
  );

  const punto = (m: number): Coordenada =>
      coord(
          turf.destination(
              turf.point(a),
              Math.abs(m),
              rumbo + (m < 0 ? 180 : 0),
              { units: 'meters' }
          ).geometry.coordinates
      );

  return {
    'Perimetral A': [
      punto(-per),
      punto(0)
    ],

    'Central A': [
      punto(mitad - semiCentral),
      punto(mitad)
    ],

    'Central B': [
      punto(mitad),
      punto(mitad + semiCentral)
    ],

    'Central sencilla': [
      punto(mitad - semiCentral),
      punto(mitad + semiCentral)
    ],

    'Central fusionado': [
      punto(mitad - semiCentral),
      punto(mitad + semiCentral)
    ],

    'Perimetral B': [
      punto(total),
      punto(total + per)
    ]
  };
}

function carrilesDe(c: Cuadra): CarrilBase[] {
  return c.modoCentral === 'doble'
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

function esCentral(c: Carril): boolean {
  return (
      c !== 'Perimetral A' &&
      c !== 'Perimetral B'
  );
}

// --------------------------------------------------
// PIEZAS INTERNAS DE LOS PUESTOS
// --------------------------------------------------

function piezas(p: Puesto): Parte[] {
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

function minimo(c: Cuadra): number {
  const largo = turf.distance(
      turf.point(c.tramo.inicio),
      turf.point(c.tramo.fin),
      { units: 'meters' }
  );

  return Math.min(
      0.2,
      Math.max(
          0.005,
          1.5 / Math.max(largo, 1)
      )
  );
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
  const a = seccion(
      g,
      p.desde,
      c.anchoPerimetral,
      c.anchoCentral
  )[p.carril];

  const b = seccion(
      g,
      p.hasta,
      c.anchoPerimetral,
      c.anchoCentral
  )[p.carril];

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
// COMPONENTE PRINCIPAL
// --------------------------------------------------

function App() {
  const inicial = useMemo(
      cargarProyecto,
      []
  );

  const [proyecto, setProyecto] =
      useState<Proyecto>(inicial);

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
  const [anchoCalle, setAnchoCalle] =
      useState(1.75);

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

  const originalesRef =
      useRef<Record<string, unknown>>({});

  const marcadoresRef =
      useRef<Marker[]>([]);

  const pinRef =
      useRef<Marker | null>(null);

  const arrastreRef =
      useRef<Arrastre | null>(null);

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

  useEffect(() => {
    proyectoRef.current = proyecto;
    anchoRef.current = anchoCalle;
    seleccionMultipleRef.current = seleccionMultiple;

  }, [
    proyecto,
    anchoCalle,
    seleccionMultiple
  ]);

  const numeroCuadraRef = useRef(
      Math.max(
          0,
          ...inicial.cuadras.map(
              c => Number(c.id.slice(1)) || 0
          )
      )
  );

  const numeroPuestoRef = useRef(
      Math.max(
          0,
          ...inicial.cuadras.flatMap(
              c => c.puestos.flatMap(p => [
                Number(p.id.slice(1)) || 0,

                ...piezas(p).map(
                    x => Number(x.id.slice(1)) || 0
                )
              ])
          )
      )
  );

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

  const totalPuestos =
      proyecto.cuadras.reduce(
          (n, c) => n + c.puestos.length,
          0
      );

  // ------------------------------------------------
  // SELECCIÓN CON CTRL / COMMAND
  // ------------------------------------------------

  useEffect(() => {
    seleccionarRef.current = (
        id,
        cid,
        aditivo
    ) => {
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
  // ACTUALIZAR CUADRA
  // ------------------------------------------------

  function actualizarCuadra(
      id: string,
      editar: (c: Cuadra) => Cuadra
  ) {
    setProyecto(p => ({
      ...p,

      cuadras: p.cuadras.map(
          c => c.id === id
              ? editar(c)
              : c
      )
    }));
  }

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

    const eje: Linea = [
      puntoMedio(
          seccion(
              g,
              0,
              c.anchoPerimetral,
              c.anchoCentral
          )[div.carril]
      ),

      puntoMedio(
          seccion(
              g,
              1,
              c.anchoPerimetral,
              c.anchoCentral
          )[div.carril]
      )
    ];

    const linea = turf.lineString(eje);

    const largo = turf.length(
        linea,
        { units: 'meters' }
    );

    if (largo < 0.001) return;

    const cercano = turf.nearestPointOnLine(
        linea,
        turf.point(lngLat),
        { units: 'meters' }
    );

    const f = Math.max(
        0,
        Math.min(
            1,
            (cercano.properties.location ?? 0) / largo
        )
    );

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

          const min = minimo(actual);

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
        'borrador',
        'borrador-puntos',
        'guias',
        'puestos',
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

      mapa.addLayer({
        id: 'mancha-contorno',
        type: 'line',
        source: 'mancha',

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

      mapa.addLayer({
        id: 'puestos-relleno',
        type: 'fill',
        source: 'puestos',

        paint: {
          'fill-color': ['get', 'color'],
          'fill-opacity': 0.88
        }
      });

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
                ignorarClickRef.current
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
                ignorarClickRef.current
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
            ignorarClickRef.current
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
                !arrastreRef.current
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
            if (!arrastreRef.current) {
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
                arrastreRef.current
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
            if (arrastreRef.current) return;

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

      // ---------------------------------------
      // CENTRAR EN TIANGUIS GUARDADO
      // ---------------------------------------

      const guardado = cargarProyecto();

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
      }

      setListo(true);
    });

    // ---------------------------------------
    // DIBUJO DE PERÍMETRO Y CUADRAS
    // ---------------------------------------

    mapa.on('click', e => {
      if (ignorarClickRef.current) {
        ignorarClickRef.current = false;
        return;
      }

      const p: Coordenada = [
        e.lngLat.lng,
        e.lngLat.lat
      ];

      if (modoRef.current === 'perimetro') {
        const nuevos = [
          ...verticesRef.current,
          p
        ];

        verticesRef.current = nuevos;
        setVertices(nuevos);

        setMensaje(
            `${nuevos.length} vértices. ` +
            'Pulsa «Cerrar perímetro» al terminar.'
        );
      }

      else if (modoRef.current === 'cuadra') {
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

        setProyecto(anterior => ({
          ...anterior,

          cuadras: [
            ...anterior.cuadras,

            {
              id,

              tramo: {
                inicio,
                fin: p
              },

              tipoCalle: 'local',
              recorte: 6,
              anchoPerimetral: 2,
              anchoCentral: 1.1,
              guiasManuales: null,
              modoCentral: 'doble',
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

    const v =
        perimetroPendiente ??
        proyecto.tianguis?.vertices;

    poner(
        'mancha',

        v && v.length >= 3
            ? turf.featureCollection([
              poligono(v)
            ])
            : turf.featureCollection([])
    );

    // ---------------------------------------
    // BORRADOR
    // ---------------------------------------

    poner(
        'borrador',

        vertices.length >= 2
            ? turf.featureCollection([
              turf.lineString(vertices)
            ])
            : turf.featureCollection([])
    );

    poner(
        'borrador-puntos',
        turf.featureCollection(
            vertices.map(
                p => turf.point(p)
            )
        )
    );

    // ---------------------------------------
    // GUÍAS DE TODAS LAS CUADRAS
    // ---------------------------------------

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
                [
                  puntoMedio([
                    g.a[0],
                    g.b[0]
                  ]),

                  puntoMedio([
                    g.a[1],
                    g.b[1]
                  ])
                ],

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
              color: COLORES[p.carril]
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

                  const extremos = seccion(
                      g,
                      a.hasta,
                      c.anchoPerimetral,
                      c.anchoCentral
                  )[carril];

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
    modo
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
        !t ||
        t.vertices.length < 3
    ) {
      return;
    }

    const p = coord(
        turf.pointOnFeature(
            poligono(t.vertices)
        ).geometry.coordinates
    );

    const pin = new Marker({
      color: '#287FC0'
    })
        .setLngLat(p)
        .addTo(m);

    pin.getElement().style.cursor =
        'pointer';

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
              `${t.dias.join(', ')} · ` +
              `${t.apertura}–${t.cierre}`;

          contenido.append(
              titulo,
              datos
          );

          new Popup({
            offset: 25
          })
              .setLngLat(p)
              .setDOMContent(contenido)
              .addTo(m);
        }
    );

    pinRef.current = pin;

    return () => {
      pin.remove();
    };

  }, [
    listo,
    proyecto.tianguis
  ]);

  // ------------------------------------------------
  // AGREGAR PUESTO
  // ------------------------------------------------

  function agregarPuesto(
      id: string,
      carril: CarrilBase
  ) {
    actualizarCuadra(
        id,
        c => {
          const ocupados = c.puestos
              .flatMap(
                  p => piezasOcupando(p, carril)
              )
              .sort(
                  (a, b) => a.desde - b.desde
              );

          const propios = c.puestos.filter(
              p =>
                  p.carril === carril &&
                  !p.partes
          );

          const min = minimo(c);

          const crear = (
              desde: number,
              hasta: number
          ): Puesto => ({
            id: `P${++numeroPuestoRef.current}`,
            carril,
            desde,
            hasta
          });

          if (!ocupados.length) {
            return {
              ...c,
              puestos: [
                ...c.puestos,
                crear(0, 1)
              ]
            };
          }

          // Buscar huecos.
          const huecos: {
            desde: number;
            hasta: number;
          }[] = [];

          let cursor = 0;

          for (const p of ocupados) {
            if (
                p.desde - cursor >= min
            ) {
              huecos.push({
                desde: cursor,
                hasta: p.desde
              });
            }

            cursor = Math.max(
                cursor,
                p.hasta
            );
          }

          if (1 - cursor >= min) {
            huecos.push({
              desde: cursor,
              hasta: 1
            });
          }

          // Usar espacio libre sin mover otros.
          if (huecos.length) {
            const h = huecos.reduce(
                (a, b) =>
                    b.hasta - b.desde >
                    a.hasta - a.desde
                        ? b
                        : a
            );

            return {
              ...c,
              puestos: [
                ...c.puestos,
                crear(
                    h.desde,
                    h.hasta
                )
              ]
            };
          }

          // Si solo existen fusionados,
          // no dividirlos automáticamente.
          if (!propios.length) {
            return c;
          }

          const mayor = propios.reduce(
              (a, b) =>
                  b.hasta - b.desde >
                  a.hasta - a.desde
                      ? b
                      : a
          );

          if (
              mayor.hasta - mayor.desde <
              min * 2
          ) {
            return c;
          }

          const mitad =
              (mayor.desde + mayor.hasta) / 2;

          return {
            ...c,

            puestos: [
              ...c.puestos.map(
                  p =>
                      p.id === mayor.id
                          ? {
                            ...p,
                            hasta: mitad
                          }
                          : p
              ),

              crear(
                  mitad,
                  mayor.hasta
              )
            ]
          };
        }
    );
  }

  // ------------------------------------------------
  // ELIMINAR PUESTOS SELECCIONADOS
  // ------------------------------------------------

  function eliminarSeleccionados() {
    if (
        !cuadraActual ||
        !seleccionados.length
    ) {
      return;
    }

    if (
        seleccionados.length > 1 &&
        !window.confirm(
            `¿Eliminar los ${seleccionados.length} ` +
            'puestos seleccionados?'
        )
    ) {
      return;
    }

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
        'Los huecos permanecen libres.'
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

          puestos: c.puestos.filter(
              p => !esCentral(p.carril)
          )
        })
    );

    setSeleccionados([]);

    setMensaje(
        nuevo === 'doble'
            ? 'Dos filas centrales.'
            : 'Fila central sencilla de ancho completo.'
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
      id: `P${++numeroPuestoRef.current}`,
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

    actualizarCuadra(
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

    setSeleccionados([
      nuevo.id
    ]);

    setMensaje(
        `${seleccionados.length} puestos ` +
        `fusionados en ${nuevo.id}. ` +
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

    const originales = fusion.partes.map(
        p => ({
          id: p.id,
          carril: p.carril,
          desde: p.desde,
          hasta: p.hasta
        })
    );

    actualizarCuadra(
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
            `extremo ${extremo + 1}`;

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

        marker.on('dragend', () => {
          const p = marker.getLngLat();

          actualizarCuadra(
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

                return {
                  ...actual,
                  guiasManuales: copia
                };
              }
          );
        });

        nuevos.push(marker);
      }
    }

    // ---------------------------------------
    // BOTONES + DE CARRILES
    // ---------------------------------------

    const carriles = carrilesDe(c);

    carriles.forEach(
        (carril, indice) => {
          const f =
              0.14 +
              indice *
              (
                  0.7 /
                  Math.max(
                      1,
                      carriles.length - 1
                  )
              );

          const p = puntoMedio(
              seccion(
                  g,
                  f,
                  c.anchoPerimetral,
                  c.anchoCentral
              )[carril]
          );

          const el =
              document.createElement('button');

          el.type = 'button';
          el.textContent = '+';

          el.title =
              `Agregar en ${carril}`;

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

          el.addEventListener(
              'click',
              e => {
                e.preventDefault();
                e.stopPropagation();

                agregarPuesto(
                    c.id,
                    carril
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
        }
    );

    marcadoresRef.current = nuevos;

    return () => {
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
    anchoCalle,
    modo
  ]);

  // ------------------------------------------------
  // DIBUJAR PERÍMETRO
  // ------------------------------------------------

  function comenzarPerimetro() {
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
      dias: ['Domingo'],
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

    setProyecto(p => ({
      ...p,

      tianguis: {
        id: p.tianguis?.id ?? 'T1',
        nombre,
        descripcion: form.descripcion,
        dias: form.dias,
        apertura: form.apertura,
        cierre: form.cierre,
        vertices: v
      }
    }));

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
    if (!proyecto.tianguis) return;

    primerPuntoRef.current = null;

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

  function editarDatos() {
    const t = proyecto.tianguis;

    if (!t) return;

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

  const inputStyle = {
    width: '100%',
    padding: 8,
    marginTop: 5
  };

  return (
      <div className="app">
        <div
            ref={contenedorRef}
            className="map-container"
        />

        <aside className="panel-laboratorio">
          <h2>Marchantitos</h2>
          <p>Editor de tianguis y puestos</p>

          <h4>1. Tianguis</h4>

          {!proyecto.tianguis ? (
              <button
                  disabled={
                      !listo ||
                      modo !== 'ninguno'
                  }
                  onClick={comenzarPerimetro}
              >
                Dibujar perímetro
              </button>
          ) : (
              <>
                <strong>
                  {proyecto.tianguis.nombre}
                </strong>

                <p className="nota">
                  {proyecto.tianguis.dias.join(', ')}
                  {' · '}
                  {proyecto.tianguis.apertura}
                  {'–'}
                  {proyecto.tianguis.cierre}
                </p>

                <button onClick={editarDatos}>
                  Editar datos
                </button>
              </>
          )}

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

          <hr />

          <h4>
            2. Cuadras ({proyecto.cuadras.length})
          </h4>

          <button
              disabled={
                  !listo ||
                  !proyecto.tianguis ||
                  modo !== 'ninguno'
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
            {proyecto.cuadras.map(
                (c, i) => (
                    <button
                        key={c.id}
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
                      Cuadra {i + 1}
                      {' · '}
                      {c.puestos.length} puestos
                      {' '}
                      {cuadraId === c.id ? '✓' : ''}
                    </button>
                )
            )}
          </div>

          {cuadraActual && (
              <>
                <hr />

                <h4>
                  3. Configuración de {cuadraActual.id}
                </h4>

                <label>Tipo de calle</label>

                <select
                    style={inputStyle}
                    value={cuadraActual.tipoCalle}
                    onChange={e =>
                        actualizarCuadra(
                            cuadraActual.id,
                            c => ({
                              ...c,
                              tipoCalle:
                                  e.target.value as TipoCalle,
                              guiasManuales: null
                            })
                        )
                    }
                >
                  {Object.entries(TIPOS).map(
                      ([id, t]) => (
                          <option
                              key={id}
                              value={id}
                          >
                            {t.nombre}
                          </option>
                      )
                  )}
                </select>

                <label>
                  Recorte de esquinas:
                  {' '}
                  {cuadraActual.recorte}%
                </label>

                <input
                    type="range"
                    min="0"
                    max="12"
                    step="1"
                    value={cuadraActual.recorte}
                    onChange={e =>
                        actualizarCuadra(
                            cuadraActual.id,
                            c => ({
                              ...c,
                              recorte: Number(
                                  e.target.value
                              ),
                              guiasManuales: null
                            })
                        )
                    }
                />

                <label>
                  Perimetrales:
                  {' '}
                  {cuadraActual.anchoPerimetral.toFixed(1)}
                </label>

                <input
                    type="range"
                    min="0.4"
                    max="3"
                    step="0.1"
                    value={cuadraActual.anchoPerimetral}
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
                  Los círculos de colores ajustan
                  las banquetas.
                </p>

                <h4>4. Filas centrales</h4>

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

                <hr />

                <h4>5. Agregar puestos</h4>

                {carrilesDe(cuadraActual).map(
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
                        flexShrink: 0
                      }}
                  />

                          <span
                              style={{
                                flex: 1,
                                fontSize: 12
                              }}
                          >
                    {carril}
                            {' ('}
                            {cuadraActual.puestos.filter(
                                p => p.carril === carril
                            ).length}
                            {')'}
                  </span>

                          <button
                              style={{
                                width: 35,
                                margin: 0,
                                padding: 5
                              }}
                              onClick={() =>
                                  agregarPuesto(
                                      cuadraActual.id,
                                      carril
                                  )
                              }
                          >
                            +
                          </button>
                        </div>
                    )
                )}

                <hr />

                <h4>6. Seleccionar y fusionar</h4>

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
                  {cuadraActual.puestos.map(
                      p => (
                          <button
                              key={p.id}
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
                            {p.id} · {p.carril}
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

                <p className="nota">
                  Las divisiones blancas entre
                  dos puestos simples se pueden
                  arrastrar directamente.
                  Para modificar divisiones dentro
                  de un puesto fusionado,
                  primero sepáralo.
                </p>
              </>
          )}

          <hr />

          <h4>Mapa</h4>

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
              disabled={!zoomProporcional}
              onChange={e =>
                  setAnchoCalle(
                      Number(e.target.value)
                  )
              }
          />

          <p className="nota">
            {proyecto.cuadras.length}
            {' cuadras · '}
            {totalPuestos}
            {' puestos. '}
            Guardado local automático.
          </p>

          <p className="mensaje">
            {mensaje}
          </p>
        </aside>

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
                  {proyecto.tianguis
                      ? 'Editar tianguis'
                      : 'Crear tianguis'}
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
