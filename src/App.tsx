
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
type Tramo = { inicio: Coordenada; fin: Coordenada };
type Guias = { a: Linea; b: Linea };
type TipoCalle = 'local' | 'secundaria' | 'principal';
type ModoDibujo = 'ninguno' | 'perimetro' | 'cuadra';

const CARRILES = [
  { id: 'Perimetral A', color: '#55B894' },
  { id: 'Central A', color: '#628FCF' },
  { id: 'Central B', color: '#957CC6' },
  { id: 'Perimetral B', color: '#E5AE62' }
] as const;

type Carril = (typeof CARRILES)[number]['id'];

type Puesto = {
  id: string;
  carril: Carril;
  desde: number;
  hasta: number;
};

type Cuadra = {
  id: string;
  tramo: Tramo;
  tipoCalle: TipoCalle;
  recorte: number;
  anchoPerimetral: number;
  anchoCentral: number;
  guiasManuales: Guias | null;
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

const ALMACEN = 'marchantitos-editor-v2';

const DIAS = [
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
  'Domingo'
];

const TIPOS_CALLE: Record<
    TipoCalle,
    { nombre: string; baseZ17: number }
> = {
  local: {
    nombre: 'Local',
    baseZ17: 9
  },
  secundaria: {
    nombre: 'Secundaria',
    baseZ17: 12
  },
  principal: {
    nombre: 'Avenida principal',
    baseZ17: 17
  }
};

// Anchos que utilizamos para el zoom proporcional.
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
// GUARDADO LOCAL
// --------------------------------------------------

function cargarProyecto(): Proyecto {
  try {
    const texto = localStorage.getItem(ALMACEN);

    if (!texto) {
      return {
        tianguis: null,
        cuadras: []
      };
    }

    const datos = JSON.parse(texto) as Proyecto;

    if (!datos || !Array.isArray(datos.cuadras)) {
      throw new Error('Formato incorrecto');
    }

    return datos;

  } catch {
    return {
      tianguis: null,
      cuadras: []
    };
  }
}

// --------------------------------------------------
// UTILIDADES GEOMÉTRICAS
// --------------------------------------------------

function coordenada(p: number[]): Coordenada {
  return [p[0], p[1]];
}

function interpolar(
    linea: Linea,
    fraccion: number
): Coordenada {
  const forma = turf.lineString(linea);

  const metros = turf.length(forma, {
    units: 'meters'
  });

  return coordenada(
      turf.along(
          forma,
          metros * Math.max(0, Math.min(1, fraccion)),
          { units: 'meters' }
      ).geometry.coordinates
  );
}

function desplazar(
    punto: Coordenada,
    rumbo: number,
    metros: number
): Coordenada {
  if (Math.abs(metros) < 0.000001) {
    return punto;
  }

  return coordenada(
      turf.destination(
          turf.point(punto),
          Math.abs(metros),
          rumbo + (metros >= 0 ? 90 : -90),
          { units: 'meters' }
      ).geometry.coordinates
  );
}

function poligonoDe(vertices: Coordenada[]) {
  return turf.polygon([
    [...vertices, vertices[0]]
  ]);
}

// --------------------------------------------------
// GUÍAS AUTOMÁTICAS DE CADA CUADRA
// --------------------------------------------------

function obtenerGuias(
    cuadra: Cuadra,
    anchoVisual: number
): Guias {
  // Si el administrador corrigió las guías,
  // utilizar esas posiciones.
  if (cuadra.guiasManuales) {
    return cuadra.guiasManuales;
  }

  const { inicio, fin } = cuadra.tramo;

  const a = interpolar(
      [inicio, fin],
      cuadra.recorte / 100
  );

  const b = interpolar(
      [inicio, fin],
      1 - cuadra.recorte / 100
  );

  const rumbo = turf.bearing(
      turf.point(a),
      turf.point(b)
  );

  const lat = (a[1] + b[1]) / 2;

  const metrosPorPixel =
      156543.03392804097 *
      Math.cos(lat * Math.PI / 180) /
      2 ** 17;

  const mitad =
      TIPOS_CALLE[cuadra.tipoCalle].baseZ17 *
      anchoVisual *
      metrosPorPixel /
      2;

  return {
    a: [
      desplazar(a, rumbo, -mitad),
      desplazar(b, rumbo, -mitad)
    ],
    b: [
      desplazar(a, rumbo, mitad),
      desplazar(b, rumbo, mitad)
    ]
  };
}

// --------------------------------------------------
// DISTRIBUCIÓN TRANSVERSAL DE PUESTOS
// --------------------------------------------------

function seccion(
    guias: Guias,
    fraccion: number,
    anchoPerimetral: number,
    anchoCentral: number
): Record<Carril, Linea> {
  const bordeA = interpolar(
      guias.a,
      fraccion
  );

  const bordeB = interpolar(
      guias.b,
      fraccion
  );

  const rumbo = turf.bearing(
      turf.point(bordeA),
      turf.point(bordeB)
  );

  const total = turf.distance(
      turf.point(bordeA),
      turf.point(bordeB),
      { units: 'meters' }
  );

  // Las centrales se ajustan al espacio disponible.
  const central = Math.min(
      anchoCentral,
      total * 0.35
  );

  // Permitir desplazamientos más allá de los bordes
  // para que los perimetrales crezcan hacia la manzana.
  const punto = (m: number): Coordenada => {
    return coordenada(
        turf.destination(
            turf.point(bordeA),
            Math.abs(m),
            rumbo + (m >= 0 ? 0 : 180),
            { units: 'meters' }
        ).geometry.coordinates
    );
  };

  return {
    'Perimetral A': [
      punto(-anchoPerimetral),
      punto(0)
    ],

    'Central A': [
      punto(total / 2 - central),
      punto(total / 2)
    ],

    'Central B': [
      punto(total / 2),
      punto(total / 2 + central)
    ],

    'Perimetral B': [
      punto(total),
      punto(total + anchoPerimetral)
    ]
  };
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

  const [puestoId, setPuestoId] =
      useState<string | null>(null);

  const [listo, setListo] =
      useState(false);

  const [mensaje, setMensaje] = useState(
      'Dibuja el perímetro del tianguis para comenzar.'
  );

  // -------------------------------------------
  // DIBUJO
  // -------------------------------------------

  const [modo, setModo] =
      useState<ModoDibujo>('ninguno');

  const [vertices, setVertices] =
      useState<Coordenada[]>([]);

  const [
    perimetroPendiente,
    setPerimetroPendiente
  ] = useState<Coordenada[] | null>(null);

  // -------------------------------------------
  // FORMULARIO
  // -------------------------------------------

  const [formularioAbierto, setFormularioAbierto] =
      useState(false);

  const [form, setForm] = useState({
    nombre: '',
    descripcion: '',
    dias: ['Domingo'],
    apertura: '07:00',
    cierre: '16:00'
  });

  // -------------------------------------------
  // CÁMARA Y CALLES
  // -------------------------------------------

  const [pitch, setPitch] =
      useState(40);

  const [bearing, setBearing] =
      useState(-20);

  const [zoom, setZoom] =
      useState(17);

  const [anchoCalle, setAnchoCalle] =
      useState(1.75);

  const [
    zoomProporcional,
    setZoomProporcional
  ] = useState(true);

  // -------------------------------------------
  // REFERENCIAS
  // -------------------------------------------

  const mapaContenedorRef =
      useRef<HTMLDivElement>(null);

  const mapaRef =
      useRef<MapLibreMap | null>(null);

  const modoRef =
      useRef<ModoDibujo>('ninguno');

  const verticesRef =
      useRef<Coordenada[]>([]);

  const primerPuntoRef =
      useRef<Coordenada | null>(null);

  const anchosOriginalesRef =
      useRef<Record<string, unknown>>({});

  const marcadoresRef =
      useRef<Marker[]>([]);

  const pinRef =
      useRef<Marker | null>(null);

  const contadorCuadraRef = useRef(
      Math.max(
          0,
          ...inicial.cuadras.map(
              c => Number(c.id.replace(/^C/, '')) || 0
          )
      )
  );

  const contadorPuestoRef = useRef(
      Math.max(
          0,
          ...inicial.cuadras.flatMap(
              c => c.puestos.map(
                  p => Number(p.id.replace(/^P/, '')) || 0
              )
          )
      )
  );

  // -------------------------------------------
  // CUADRA Y PUESTO SELECCIONADOS
  // -------------------------------------------

  const cuadraActual =
      proyecto.cuadras.find(
          c => c.id === cuadraId
      ) ?? null;

  const puestoActual =
      cuadraActual?.puestos.find(
          p => p.id === puestoId
      ) ?? null;

  const totalPuestos =
      proyecto.cuadras.reduce(
          (n, c) => n + c.puestos.length,
          0
      );

  function actualizarCuadra(
      id: string,
      editar: (c: Cuadra) => Cuadra
  ) {
    setProyecto(p => ({
      ...p,
      cuadras: p.cuadras.map(
          c => c.id === id ? editar(c) : c
      )
    }));
  }

  // -------------------------------------------
  // PERSISTENCIA LOCAL
  // -------------------------------------------

  useEffect(() => {
    try {
      localStorage.setItem(
          ALMACEN,
          JSON.stringify(proyecto)
      );
    } catch (e) {
      console.warn(
          'No se pudo guardar el proyecto local:',
          e
      );
    }
  }, [proyecto]);

  // -------------------------------------------
  // INICIALIZAR MAPA
  // -------------------------------------------

  useEffect(() => {
    if (!mapaContenedorRef.current) {
      return;
    }

    const mapa = new MapLibreMap({
      container: mapaContenedorRef.current,

      style:
          'https://tiles.openfreemap.org/styles/liberty',

      center: [-103.3333, 20.7047],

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

    // Cierre del perímetro mediante botón.
    mapa.doubleClickZoom.disable();

    const observer = new ResizeObserver(
        () => mapa.resize()
    );

    observer.observe(
        mapaContenedorRef.current
    );

    mapa.on('zoomend', () => {
      setZoom(
          Number(mapa.getZoom().toFixed(2))
      );
    });

    mapa.on('load', () => {
      const anteriores:
          Record<string, unknown> = {};

      // Guardar estilos originales de calles.
      for (const id of Object.keys(ANCHOS_Z17)) {
        if (mapa.getLayer(id)?.type !== 'line') {
          continue;
        }

        const valor = mapa.getPaintProperty(
            id,
            'line-width'
        );

        if (valor !== undefined) {
          anteriores[id] = valor;
        }
      }

      anchosOriginalesRef.current =
          anteriores;

      // ---------------------------------------
      // FUENTES GEOJSON
      // ---------------------------------------

      for (const id of [
        'mancha',
        'borrador',
        'borrador-puntos',
        'guias',
        'puestos'
      ]) {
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
      // DIBUJO PROVISIONAL DEL PERÍMETRO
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
      // GUÍAS DE TODAS LAS CUADRAS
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
      // TODOS LOS PUESTOS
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

      mapa.addLayer({
        id: 'puesto-seleccionado',
        type: 'line',
        source: 'puestos',

        filter: [
          '==',
          ['get', 'id'],
          ''
        ],

        paint: {
          'line-color': '#222222',
          'line-width': 3
        }
      });

      // ---------------------------------------
      // SELECCIONAR PUESTOS EN EL MAPA
      // ---------------------------------------

      mapa.on(
          'click',
          'puestos-relleno',
          e => {
            if (modoRef.current !== 'ninguno') {
              return;
            }

            const props =
                e.features?.[0]?.properties;

            if (
                typeof props?.cuadraId === 'string' &&
                typeof props?.id === 'string'
            ) {
              setCuadraId(props.cuadraId);
              setPuestoId(props.id);
            }
          }
      );

      // Seleccionar una cuadra tocando sus guías.
      mapa.on(
          'click',
          'guias-lineas',
          e => {
            if (modoRef.current !== 'ninguno') {
              return;
            }

            const id =
                e.features?.[0]?.properties?.cuadraId;

            if (typeof id === 'string') {
              setCuadraId(id);
              setPuestoId(null);
            }
          }
      );

      mapa.on(
          'mouseenter',
          'puestos-relleno',
          () => {
            if (modoRef.current === 'ninguno') {
              mapa.getCanvas().style.cursor =
                  'pointer';
            }
          }
      );

      mapa.on(
          'mouseleave',
          'puestos-relleno',
          () => {
            mapa.getCanvas().style.cursor =
                modoRef.current === 'ninguno'
                    ? ''
                    : 'crosshair';
          }
      );

      // Si ya existía un tianguis guardado,
      // ubicar la cámara en él.
      if (
          inicial.tianguis?.vertices?.length >= 3
      ) {
        const caja = turf.bbox(
            poligonoDe(
                inicial.tianguis.vertices
            )
        );

        mapa.fitBounds(
            [
              [caja[0], caja[1]],
              [caja[2], caja[3]]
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
    // DIBUJO SOBRE EL MAPA
    // ---------------------------------------

    mapa.on('click', e => {
      const punto: Coordenada = [
        e.lngLat.lng,
        e.lngLat.lat
      ];

      // Dibujar perímetro.
      if (modoRef.current === 'perimetro') {
        const nuevos = [
          ...verticesRef.current,
          punto
        ];

        verticesRef.current = nuevos;
        setVertices(nuevos);

        setMensaje(
            `${nuevos.length} vértices. Marca el contorno y pulsa «Cerrar perímetro».`
        );
      }

      // Dibujar una cuadra.
      else if (modoRef.current === 'cuadra') {
        if (!primerPuntoRef.current) {
          primerPuntoRef.current = punto;

          setMensaje(
              'Primer extremo marcado. Haz clic en la otra esquina.'
          );

          return;
        }

        const primero =
            primerPuntoRef.current;

        const distancia = turf.distance(
            turf.point(primero),
            turf.point(punto),
            { units: 'meters' }
        );

        if (distancia < 10) {
          setMensaje(
              'El tramo debe medir al menos 10 metros.'
          );
          return;
        }

        const nuevaId =
            `C${++contadorCuadraRef.current}`;

        setProyecto(actual => ({
          ...actual,

          cuadras: [
            ...actual.cuadras,

            {
              id: nuevaId,

              tramo: {
                inicio: primero,
                fin: punto
              },

              tipoCalle: 'local',
              recorte: 6,
              anchoPerimetral: 2,
              anchoCentral: 1.1,
              guiasManuales: null,
              puestos: []
            }
          ]
        }));

        setCuadraId(nuevaId);
        setPuestoId(null);

        primerPuntoRef.current = null;
        modoRef.current = 'ninguno';

        setModo('ninguno');

        mapa.getCanvas().style.cursor =
            '';

        setMensaje(
            `Cuadra ${nuevaId} creada. Las anteriores se conservaron.`
        );
      }
    });

    mapa.on('error', e => {
      console.error(
          'MapLibre:',
          e.error
      );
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

  // -------------------------------------------
  // CÁMARA
  // -------------------------------------------

  useEffect(() => {
    if (!listo) {
      return;
    }

    mapaRef.current?.setPitch(pitch);
    mapaRef.current?.setBearing(bearing);

  }, [
    pitch,
    bearing,
    listo
  ]);

  // -------------------------------------------
  // ZOOM PROPORCIONAL
  // -------------------------------------------

  useEffect(() => {
    const mapa = mapaRef.current;

    if (!listo || !mapa) {
      return;
    }

    for (
        const [id, base]
        of Object.entries(ANCHOS_Z17)
        ) {
      if (
          !mapa.getLayer(id) ||
          !(id in anchosOriginalesRef.current)
      ) {
        continue;
      }

      mapa.setPaintProperty(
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
              : anchosOriginalesRef.current[id]
      );
    }

  }, [
    listo,
    anchoCalle,
    zoomProporcional
  ]);

  // -------------------------------------------
  // ACTUALIZAR TODAS LAS GEOMETRÍAS
  // -------------------------------------------

  useEffect(() => {
    const mapa = mapaRef.current;

    if (!listo || !mapa) {
      return;
    }

    const poner = (
        id: string,
        datos: Parameters<
            GeoJSONSource['setData']
        >[0]
    ) => {
      const fuente = mapa.getSource(
          id
      ) as GeoJSONSource | undefined;

      if (fuente) {
        void fuente.setData(datos);
      }
    };

    // ---------------------------------------
    // PERÍMETRO Y MANCHA
    // ---------------------------------------

    const verticesMancha =
        perimetroPendiente ??
        proyecto.tianguis?.vertices;

    poner(
        'mancha',

        verticesMancha &&
        verticesMancha.length >= 3

            ? turf.featureCollection([
              poligonoDe(verticesMancha)
            ])

            : turf.featureCollection([])
    );

    // ---------------------------------------
    // PERÍMETRO EN PROCESO DE DIBUJO
    // ---------------------------------------

    const temporales = [];

    if (vertices.length >= 2) {
      temporales.push(
          turf.lineString(vertices)
      );
    }

    poner(
        'borrador',
        turf.featureCollection(temporales)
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

    const guiasGeo =
        proyecto.cuadras.flatMap(c => {
          const g = obtenerGuias(
              c,
              anchoCalle
          );

          const centro0 = interpolar(
              [g.a[0], g.b[0]],
              0.5
          );

          const centro1 = interpolar(
              [g.a[1], g.b[1]],
              0.5
          );

          const seleccionada =
              c.id === cuadraId;

          return [
            turf.lineString(
                g.a,
                {
                  cuadraId: c.id,
                  color: '#149D70',
                  seleccionada
                }
            ),

            turf.lineString(
                g.b,
                {
                  cuadraId: c.id,
                  color: '#D28B27',
                  seleccionada
                }
            ),

            turf.lineString(
                [centro0, centro1],
                {
                  cuadraId: c.id,
                  color: '#62718A',
                  seleccionada
                }
            )
          ];
        });

    poner(
        'guias',
        turf.featureCollection(guiasGeo)
    );

    // ---------------------------------------
    // PUESTOS DE TODAS LAS CUADRAS
    // ---------------------------------------

    const puestosGeo =
        proyecto.cuadras.flatMap(c => {
          const g = obtenerGuias(
              c,
              anchoCalle
          );

          return c.puestos.map(p => {
            const principio = seccion(
                g,
                p.desde,
                c.anchoPerimetral,
                c.anchoCentral
            )[p.carril];

            const final = seccion(
                g,
                p.hasta,
                c.anchoPerimetral,
                c.anchoCentral
            )[p.carril];

            const color = CARRILES.find(
                carril => carril.id === p.carril
            )!.color;

            return turf.polygon(
                [[
                  principio[0],
                  final[0],
                  final[1],
                  principio[1],
                  principio[0]
                ]],
                {
                  id: p.id,
                  cuadraId: c.id,
                  carril: p.carril,
                  color
                }
            );
          });
        });

    poner(
        'puestos',
        turf.featureCollection(puestosGeo)
    );

  }, [
    listo,
    proyecto,
    cuadraId,
    anchoCalle,
    vertices,
    perimetroPendiente
  ]);

  // -------------------------------------------
  // RESALTAR PUESTO SELECCIONADO
  // -------------------------------------------

  useEffect(() => {
    const mapa = mapaRef.current;

    if (
        !listo ||
        !mapa?.getLayer('puesto-seleccionado')
    ) {
      return;
    }

    mapa.setFilter(
        'puesto-seleccionado',
        [
          '==',
          ['get', 'id'],
          puestoId ?? ''
        ]
    );

  }, [
    listo,
    puestoId
  ]);

  // -------------------------------------------
  // PIN DEL TIANGUIS
  // -------------------------------------------

  useEffect(() => {
    pinRef.current?.remove();
    pinRef.current = null;

    const mapa = mapaRef.current;
    const t = proyecto.tianguis;

    if (
        !listo ||
        !mapa ||
        !t ||
        t.vertices.length < 3
    ) {
      return;
    }

    const ubicacion = turf.pointOnFeature(
        poligonoDe(t.vertices)
    ).geometry.coordinates;

    const marker = new Marker({
      color: '#287FC0'
    })
        .setLngLat(coordenada(ubicacion))
        .addTo(mapa);

    marker.getElement().style.cursor =
        'pointer';

    marker.getElement().addEventListener(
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
              `${t.dias.join(', ')} · ${t.apertura}–${t.cierre}`;

          contenido.append(
              titulo,
              datos
          );

          new Popup({
            offset: 25
          })
              .setLngLat(
                  coordenada(ubicacion)
              )
              .setDOMContent(contenido)
              .addTo(mapa);
        }
    );

    pinRef.current = marker;

    return () => {
      marker.remove();
    };

  }, [
    listo,
    proyecto.tianguis
  ]);

  // -------------------------------------------
  // GUÍAS ARRASTRABLES DE LA CUADRA ACTUAL
  // -------------------------------------------

  useEffect(() => {
    marcadoresRef.current.forEach(
        m => m.remove()
    );

    marcadoresRef.current = [];

    const mapa = mapaRef.current;

    if (
        !listo ||
        !mapa ||
        !cuadraActual ||
        modo !== 'ninguno'
    ) {
      return;
    }

    const g = obtenerGuias(
        cuadraActual,
        anchoCalle
    );

    const nuevos: Marker[] = [];

    // ---------------------------------------
    // CUATRO PUNTOS ARRASTRABLES
    // ---------------------------------------

    for (
        const lado of ['a', 'b'] as const
        ) {
      for (
          const extremo of [0, 1] as const
          ) {
        const el =
            document.createElement('div');

        Object.assign(
            el.style,
            {
              width: '18px',
              height: '18px',
              borderRadius: '50%',
              background: 'white',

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

        el.title =
            `Arrastra el extremo ${extremo + 1} de la orilla ${lado.toUpperCase()}`;

        const marker = new Marker({
          element: el,
          draggable: true,
          anchor: 'center'
        })
            .setLngLat(
                g[lado][extremo]
            )
            .addTo(mapa);

        marker.on('dragend', () => {
          const p = marker.getLngLat();

          actualizarCuadra(
              cuadraActual.id,
              actual => {
                const anterior = obtenerGuias(
                    actual,
                    anchoCalle
                );

                const guias: Guias = {
                  a: [
                    [...anterior.a[0]],
                    [...anterior.a[1]]
                  ],
                  b: [
                    [...anterior.b[0]],
                    [...anterior.b[1]]
                  ]
                };

                guias[lado][extremo] = [
                  p.lng,
                  p.lat
                ];

                return {
                  ...actual,
                  guiasManuales: guias
                };
              }
          );

          setMensaje(
              `Guías de ${cuadraActual.id} corregidas manualmente.`
          );
        });

        nuevos.push(marker);
      }
    }

    // ---------------------------------------
    // BOTONES + DE LOS CUATRO CARRILES
    // ---------------------------------------

    CARRILES.forEach(
        (carril, indice) => {
          const fraccion =
              0.16 + indice * 0.2;

          const extremos = seccion(
              g,
              fraccion,
              cuadraActual.anchoPerimetral,
              cuadraActual.anchoCentral
          )[carril.id];

          const posicion = interpolar(
              extremos,
              0.5
          );

          const boton =
              document.createElement('button');

          boton.type = 'button';
          boton.textContent = '+';

          boton.title =
              `Agregar puesto en ${carril.id} (${cuadraActual.id})`;

          Object.assign(
              boton.style,
              {
                width: '30px',
                height: '30px',
                borderRadius: '50%',
                border: '2px solid white',
                background: carril.color,
                fontSize: '22px',
                fontWeight: 'bold',
                lineHeight: '22px',
                cursor: 'pointer',
                boxShadow: '0 2px 6px #0005'
              }
          );

          boton.addEventListener(
              'click',
              e => {
                e.preventDefault();
                e.stopPropagation();

                agregarPuesto(
                    cuadraActual.id,
                    carril.id
                );
              }
          );

          const marker = new Marker({
            element: boton,
            anchor: 'center'
          })
              .setLngLat(posicion)
              .addTo(mapa);

          nuevos.push(marker);
        }
    );

    marcadoresRef.current = nuevos;

    return () => {
      nuevos.forEach(
          m => m.remove()
      );

      if (marcadoresRef.current === nuevos) {
        marcadoresRef.current = [];
      }
    };

  }, [
    listo,
    cuadraActual,
    anchoCalle,
    modo
  ]);

  // -------------------------------------------
  // AGREGAR PUESTO A UNA CUADRA CONCRETA
  // -------------------------------------------

  function agregarPuesto(
      idCuadra: string,
      carril: Carril
  ) {
    actualizarCuadra(
        idCuadra,
        c => {
          const existentes = c.puestos
              .filter(p => p.carril === carril)
              .sort((a, b) => a.desde - b.desde);

          const crear = (
              desde: number,
              hasta: number
          ): Puesto => ({
            id: `P${++contadorPuestoRef.current}`,
            carril,
            desde,
            hasta
          });

          // Primer puesto.
          if (!existentes.length) {
            return {
              ...c,
              puestos: [
                ...c.puestos,
                crear(0, 1)
              ]
            };
          }

          // Buscar espacios disponibles.
          const huecos: Array<{
            desde: number;
            hasta: number;
          }> = [];

          let cursor = 0;

          for (const p of existentes) {
            if (p.desde > cursor + 0.0001) {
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

          if (cursor < 0.9999) {
            huecos.push({
              desde: cursor,
              hasta: 1
            });
          }

          // Reutilizar huecos sin mover otros puestos.
          if (huecos.length) {
            const hueco = huecos.reduce(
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
                    hueco.desde,
                    hueco.hasta
                )
              ]
            };
          }

          // Si el carril está lleno,
          // dividir el puesto más grande.
          const mayor = existentes.reduce(
              (a, b) =>
                  b.hasta - b.desde >
                  a.hasta - a.desde
                      ? b
                      : a
          );

          if (
              mayor.hasta - mayor.desde < 0.04
          ) {
            return c;
          }

          const mitad =
              (mayor.desde + mayor.hasta) / 2;

          return {
            ...c,

            puestos: [
              ...c.puestos.map(p =>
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

  // -------------------------------------------
  // ELIMINAR PUESTO
  // -------------------------------------------

  function eliminarPuesto() {
    if (
        !cuadraActual ||
        !puestoId
    ) {
      return;
    }

    actualizarCuadra(
        cuadraActual.id,
        c => ({
          ...c,
          puestos: c.puestos.filter(
              p => p.id !== puestoId
          )
        })
    );

    setPuestoId(null);
  }

  // -------------------------------------------
  // COMENZAR PERÍMETRO
  // -------------------------------------------

  function comenzarPerimetro() {
    verticesRef.current = [];
    setVertices([]);

    modoRef.current = 'perimetro';
    setModo('perimetro');

    mapaRef.current?.getCanvas().style.setProperty(
        'cursor',
        'crosshair'
    );

    setMensaje(
        'Haz clic alrededor del tianguis. Necesitamos al menos tres vértices.'
    );
  }

  // -------------------------------------------
  // CERRAR PERÍMETRO
  // -------------------------------------------

  function cerrarPerimetro() {
    if (
        verticesRef.current.length < 3
    ) {
      setMensaje(
          'Faltan vértices: marca al menos tres puntos.'
      );

      return;
    }

    setPerimetroPendiente([
      ...verticesRef.current
    ]);

    verticesRef.current = [];
    setVertices([]);

    modoRef.current = 'ninguno';
    setModo('ninguno');

    mapaRef.current?.getCanvas().style.setProperty(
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

  // -------------------------------------------
  // GUARDAR TIANGUIS
  // -------------------------------------------

  function guardarTianguis() {
    const nombre = form.nombre.trim();

    if (
        !nombre ||
        !form.dias.length ||
        form.apertura >= form.cierre
    ) {
      setMensaje(
          'Escribe un nombre, elige al menos un día y revisa el horario.'
      );

      return;
    }

    const verticesFinales =
        perimetroPendiente ??
        proyecto.tianguis?.vertices;

    if (
        !verticesFinales ||
        verticesFinales.length < 3
    ) {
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
        vertices: verticesFinales
      }
    }));

    setPerimetroPendiente(null);
    setFormularioAbierto(false);

    setMensaje(
        `Tianguis «${nombre}» guardado. Ahora puedes dibujar sus cuadras.`
    );

    const caja = turf.bbox(
        poligonoDe(verticesFinales)
    );

    mapaRef.current?.fitBounds(
        [
          [caja[0], caja[1]],
          [caja[2], caja[3]]
        ],
        {
          padding: 80,
          maxZoom: 17.5
        }
    );
  }

  // -------------------------------------------
  // CANCELAR DIBUJO
  // -------------------------------------------

  function cancelarDibujo() {
    modoRef.current = 'ninguno';
    setModo('ninguno');

    verticesRef.current = [];
    setVertices([]);

    primerPuntoRef.current = null;

    mapaRef.current?.getCanvas().style.setProperty(
        'cursor',
        ''
    );

    setMensaje(
        'Dibujo cancelado. Se conservaron todos los datos anteriores.'
    );
  }

  // -------------------------------------------
  // COMENZAR OTRA CUADRA
  // -------------------------------------------

  function comenzarCuadra() {
    if (!proyecto.tianguis) {
      return;
    }

    primerPuntoRef.current = null;

    modoRef.current = 'cuadra';
    setModo('cuadra');

    setPuestoId(null);

    mapaRef.current?.getCanvas().style.setProperty(
        'cursor',
        'crosshair'
    );

    setMensaje(
        'Marca el comienzo y el final de una cuadra, sobre el eje de la calle.'
    );
  }

  // -------------------------------------------
  // EDITAR DATOS DEL TIANGUIS
  // -------------------------------------------

  function editarDatos() {
    if (!proyecto.tianguis) {
      return;
    }

    const t = proyecto.tianguis;

    setForm({
      nombre: t.nombre,
      descripcion: t.descripcion,
      dias: [...t.dias],
      apertura: t.apertura,
      cierre: t.cierre
    });

    setFormularioAbierto(true);
  }

  // -------------------------------------------
  // INTERFAZ
  // -------------------------------------------

  const estilInput = {
    width: '100%',
    padding: '8px',
    marginTop: '5px'
  };

  return (
      <div className="app">
        <div
            ref={mapaContenedorRef}
            className="map-container"
        />

        <aside className="panel-laboratorio">
          <h2>Marchantitos</h2>

          <p>
            Editor de tianguis y cuadras
          </p>

          <h4>1. Tianguis</h4>

          {!proyecto.tianguis ? (
              <button
                  onClick={comenzarPerimetro}
                  disabled={
                      !listo ||
                      modo !== 'ninguno'
                  }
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
                  Editar datos del tianguis
                </button>
              </>
          )}

          {modo === 'perimetro' && (
              <>
                <p className="mensaje">
                  Vértices marcados: {vertices.length}
                </p>

                <button
                    onClick={cerrarPerimetro}
                    disabled={vertices.length < 3}
                >
                  Cerrar perímetro
                </button>

                <button onClick={cancelarDibujo}>
                  Cancelar dibujo
                </button>
              </>
          )}

          <hr />

          <h4>
            2. Cuadras ({proyecto.cuadras.length})
          </h4>

          <button
              onClick={comenzarCuadra}
              disabled={
                  !listo ||
                  !proyecto.tianguis ||
                  modo !== 'ninguno'
              }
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
                maxHeight: 170,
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
                          setPuestoId(null);
                        }}
                        style={{
                          background:
                              cuadraId === c.id
                                  ? '#DCEAFE'
                                  : '#F3F4F6',

                          fontWeight:
                              cuadraId === c.id
                                  ? 'bold'
                                  : 'normal'
                        }}
                    >
                      Cuadra {i + 1}
                      {' · '}
                      {c.puestos.length} puestos
                      {cuadraId === c.id ? ' ✓' : ''}
                    </button>
                )
            )}
          </div>

          {cuadraActual && (
              <>
                <hr />

                <h4>
                  3. Ajustes de {cuadraActual.id}
                </h4>

                <label>
                  Tipo de calle
                </label>

                <select
                    value={cuadraActual.tipoCalle}
                    style={estilInput}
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
                  {Object.entries(TIPOS_CALLE).map(
                      ([id, tipo]) => (
                          <option
                              key={id}
                              value={id}
                          >
                            {tipo.nombre}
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
                              recorte:
                                  Number(e.target.value),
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
                              anchoPerimetral:
                                  Number(e.target.value)
                            })
                        )
                    }
                />

                <label>
                  Centrales:
                  {' '}
                  {cuadraActual.anchoCentral.toFixed(1)}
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
                              anchoCentral:
                                  Number(e.target.value)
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
                  Arrastra los cuatro círculos
                  para alinear esta cuadra con
                  las banquetas. Los otros
                  tramos no se modifican.
                </p>

                <h4>
                  4. Agregar puestos
                </h4>

                {CARRILES.map(carril => (
                    <div
                        key={carril.id}
                        style={{
                          display: 'flex',
                          gap: 8,
                          alignItems: 'center',
                          marginBottom: 5
                        }}
                    >
                <span
                    style={{
                      background: carril.color,
                      width: 12,
                      height: 12,
                      borderRadius: 2
                    }}
                />

                      <span
                          style={{
                            flex: 1,
                            fontSize: 12
                          }}
                      >
                  {carril.id}
                        {' ('}
                        {cuadraActual.puestos.filter(
                            p => p.carril === carril.id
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
                                  carril.id
                              )
                          }
                      >
                        +
                      </button>
                    </div>
                ))}

                <h4>
                  Puestos de esta cuadra
                </h4>

                <div
                    style={{
                      maxHeight: 155,
                      overflowY: 'auto'
                    }}
                >
                  {cuadraActual.puestos.map(p => (
                      <button
                          key={p.id}
                          onClick={() =>
                              setPuestoId(p.id)
                          }
                          style={{
                            background:
                                puestoId === p.id
                                    ? '#DCEAFE'
                                    : '#F3F4F6'
                          }}
                      >
                        {p.id} · {p.carril}
                      </button>
                  ))}
                </div>

                {puestoActual && (
                    <button
                        onClick={eliminarPuesto}
                        style={{
                          color: '#B42318'
                        }}
                    >
                      − Eliminar {puestoActual.id}
                      {' (deja hueco)'}
                    </button>
                )}
              </>
          )}

          <hr />

          <h4>Mapa</h4>

          <label>
            Pitch: {pitch}°
          </label>

          <input
              type="range"
              min="0"
              max="60"
              value={pitch}
              onChange={e =>
                  setPitch(
                      Number(e.target.value)
                  )
              }
          />

          <label>
            Bearing: {bearing}°
          </label>

          <input
              type="range"
              min="-180"
              max="180"
              value={bearing}
              onChange={e =>
                  setBearing(
                      Number(e.target.value)
                  )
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
            Total:
            {' '}
            {proyecto.cuadras.length}
            {' '}
            cuadras y
            {' '}
            {totalPuestos}
            {' '}
            puestos.
            Guardado automático en
            este navegador.
          </p>

          <p className="mensaje">
            {mensaje}
          </p>
        </aside>

        {/* ------------------------------------
          FORMULARIO DEL TIANGUIS
         ------------------------------------ */}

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

                <label>
                  Nombre
                </label>

                <input
                    style={estilInput}
                    value={form.nombre}
                    autoFocus
                    onChange={e =>
                        setForm(f => ({
                          ...f,
                          nombre: e.target.value
                        }))
                    }
                    placeholder="Ej. Tianguis Monte Carmelo"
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
                            checked={form.dias.includes(dia)}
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
                    <label>
                      Abre
                    </label>

                    <input
                        type="time"
                        style={estilInput}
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
                    <label>
                      Cierra
                    </label>

                    <input
                        type="time"
                        style={estilInput}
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
                    style={estilInput}
                    value={form.descripcion}
                    onChange={e =>
                        setForm(f => ({
                          ...f,
                          descripcion: e.target.value
                        }))
                    }
                />

                <p
                    style={{
                      fontSize: 12,
                      color: '#666'
                    }}
                >
                  Los puestos de las cuadras
                  se asociarán a este tianguis.
                </p>

                <button
                    onClick={guardarTianguis}
                    style={{
                      padding: 10,
                      marginRight: 8
                    }}
                >
                  Guardar tianguis
                </button>

                <button
                    onClick={() => {
                      setFormularioAbierto(false);
                      setPerimetroPendiente(null);
                    }}
                    style={{ padding: 10 }}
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
