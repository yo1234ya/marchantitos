import { useEffect, useMemo, useRef, useState } from 'react';
import { Map as MapLibreMap, Marker, NavigationControl, type GeoJSONSource, type ExpressionSpecification } from 'maplibre-gl';
import * as turf from '@turf/turf';
import { supabase } from './lib/supabase';
import { decodificar } from './lib/persistencia';
import { disponibilidadPuesto, prepararMapaVisitante } from './Editor';
import { crearCapaTechos } from './TechosVisitante';
import { aplicarEstiloMapaVisitante } from './estiloMapaVisitante';
import {
  crearAjusteCalles, ANCHO_VISUAL_INICIAL, estilosMapaTianguis, horarioCompletoValido, tianguisAbierto, nivelMapa,
  PITCH_INICIAL, vincularInteraccionTianguis, ZOOM_MANCHA, ZOOM_PUESTOS, type Coordenada
} from './mapaTianguis';
import './VistaVisitante.css';

type Mercados = ReturnType<typeof prepararMapaVisitante>;
type Mercado = Mercados[number];
const centroGuadalajara: Coordenada = [-103.3333, 20.7047];
const catedralGuadalajara: Coordenada = [-103.347, 20.67697];
const ZOOM_INICIAL = 12.6;
const PITCH_DETALLE = 54;
const COLORES_TIANGUIS = ['#BE215C', '#147F85', '#784E9B', '#AC552A', '#365F99', '#8B6427'];

function colorTianguis(tianguis: Mercado['tianguis']) {
  const numero = Number(tianguis.codigo.match(/\d+$/)?.[0]);
  return Number.isSafeInteger(numero) && numero > 0
    ? COLORES_TIANGUIS[(numero - 1) % COLORES_TIANGUIS.length]
    : COLORES_TIANGUIS[0];
}
const RADIO_CERCANIA_KM = 6;
const formatoKm = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 });
type ReferenciaVisitante = { punto: Coordenada; origen: 'dispositivo' | 'manual' };
const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const CAPAS_MANCHA = ['visitante-mancha', 'visitante-contorno'];
const CAPAS_ONDA = ['visitante-onda-contorno', 'visitante-onda-contorno-2'];
const FUENTE_PRECISION = 'visitante-precision-gps';
type UbicacionEnTianguis =
  | { tianguisId: string; estado: 'buscando' }
  | { tianguisId: string; estado: 'activa'; punto: Coordenada; precision: number }
  | { tianguisId: string; estado: 'error'; mensaje: string };

const CAPA_TOLDOS = 'visitante-toldos';
const CAPAS_PUESTOS = [CAPA_TOLDOS, 'visitante-puestos', 'visitante-puestos-borde'];
type ComercianteVisitante = { tianguis_id: string; nombre: string; puesto_ids: string[]; otros_tianguis?: string[] };

function mensajeComerciantes(codigo?: string) {
  if (codigo === 'PGRST202' || codigo === '42883') {
    return 'Supabase no encuentra la consulta de comerciantes.';
  }
  if (codigo === '42501') {
    return 'Supabase denegó el acceso a la consulta de comerciantes.';
  }
  return 'No se pudo consultar la lista de comerciantes.';
}

function categoriasDelMapa(mercados: Mercados) {
  const categorias = new Map<string, { id: string; nombre: string; color: string; cantidad: number }>();
  for (const { puestos } of mercados) {
    for (const { categoria, figura } of puestos) {
      const id = categoria?.id ?? '';
      const existente = categorias.get(id);
      if (existente) existente.cantidad++;
      else categorias.set(id, {
        id, nombre: categoria?.nombre ?? 'Sin categoría', color: figura.properties.color, cantidad: 1
      });
    }
  }
  return [...categorias.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

async function cargarMercados(): Promise<Mercados> {
  const { data, error } = await supabase.rpc('cargar_mapa_visitante');
  if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('No se pudo cargar el mapa');
  }
  const { proyecto, categorias } = decodificar({
    ...data, revision: 0, ultimo_tianguis: 0, ultimo_comerciante: 0, comerciantes: []
  });
  return prepararMapaVisitante(proyecto, categorias);
}

function centrar(mapa: MapLibreMap, mercados: Mercados, vista: 'general' | 'mancha' | 'puestos',
    referencia?: Coordenada, pitchElegido?: number) {
  if (!mercados.length) {
    if (referencia) mapa.easeTo({ center: referencia, zoom: ZOOM_INICIAL });
    return;
  }
  let [oeste, sur, este, norte] = turf.bbox(turf.featureCollection(mercados.map(m => m.mancha)));
  if (referencia) {
    oeste = Math.min(oeste, referencia[0]);
    sur = Math.min(sur, referencia[1]);
    este = Math.max(este, referencia[0]);
    norte = Math.max(norte, referencia[1]);
  }
  const maximo = vista === 'general' ? 13.5 : vista === 'mancha' ? 15.5 : 18.5;
  const minimo = vista === 'general' ? mapa.getMinZoom() : vista === 'mancha' ? ZOOM_MANCHA : ZOOM_PUESTOS;
  const margen = Math.min(64, mapa.getCanvas().clientWidth / 8, mapa.getCanvas().clientHeight / 8);
  const opciones = { maxZoom: maximo, padding: margen, bearing: mapa.getBearing() };
  const camara = mapa.cameraForBounds([[oeste, sur], [este, norte]], opciones);
  mapa.flyTo({
    center: camara?.center ?? [(oeste + este) / 2, (sur + norte) / 2],
    zoom: Math.max(minimo, camara?.zoom ?? maximo),
    bearing: opciones.bearing,
    pitch: pitchElegido ?? (vista === 'puestos' ? PITCH_DETALLE : vista === 'general' ? 0 : mapa.getPitch())
  });
}

function horario(t: Mercado['tianguis']) {
  return horarioCompletoValido(t.apertura, t.cierre) ? `${t.apertura}–${t.cierre}` : 'Horario por definir';
}

function enfocarPuesto(mapa: MapLibreMap, puesto: Mercado['puestos'][number], pitch?: number) {
  const [lng, lat] = turf.pointOnFeature(puesto.figura).geometry.coordinates;
  mapa.easeTo({ center: [lng, lat], zoom: Math.max(18.4, mapa.getZoom()), pitch: pitch ?? PITCH_DETALLE });
}

function enlaceWhatsApp(mercado: Mercado, puesto: Mercado['puestos'][number]) {
  const enlace = new URL('/', window.location.origin);
  enlace.searchParams.set('puesto', puesto.puesto.id);
  const nombre = puesto.puesto.nombreComercial?.trim() || 'Puesto comercial';
  const mensaje = `${nombre} · ${mercado.tianguis.nombre}\n${enlace.href}`;
  return `https://wa.me/?text=${encodeURIComponent(mensaje)}`;
}

function quitarPuestoDeLaUrl() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('puesto')) return;
  url.searchParams.delete('puesto');
  window.history.replaceState(window.history.state, '', url);
}

export default function VistaVisitante() {
  const contenedor = useRef<HTMLDivElement>(null);
  const mapaRef = useRef<MapLibreMap | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const techosRef = useRef<ReturnType<typeof crearCapaTechos> | null>(null);
  const ajusteCallesRef = useRef<ReturnType<typeof crearAjusteCalles> | null>(null);
  const eligiendoPunto = useRef(false);
  const solicitudUbicacion = useRef(0);
  const pitchElegido = useRef<number | undefined>(undefined);
  const puestoCompartidoPendiente = useRef(new URLSearchParams(window.location.search).get('puesto'));
  const [vistaInclinada, setVistaInclinada] = useState(false);

  function cambiarVista(perspectiva: boolean) {
    const mapa = mapaRef.current;
    if (!mapa) return;
    const pitch = perspectiva ? PITCH_DETALLE : 0;
    pitchElegido.current = pitch;
    setVistaInclinada(perspectiva);
    mapa.easeTo({ pitch });
  }
  function girarVista(grados: number) {
    const mapa = mapaRef.current;
    if (mapa) mapa.easeTo({ bearing: mapa.getBearing() + grados });
  }

  const [ubicacionInterior, setUbicacionInterior] = useState<UbicacionEnTianguis | null>(null);
  const [referencia, setReferencia] = useState<ReferenciaVisitante | null>(null);
  const [cercaDeMi, setCercaDeMi] = useState(false);
  const [marcando, setMarcando] = useState(false);
  const [ubicando, setUbicando] = useState(false);
  const [avisoUbicacion, setAvisoUbicacion] = useState('');
  const [mercados, setMercados] = useState<Mercados | null>(null);
  const [comerciantes, setComerciantes] = useState<ComercianteVisitante[]>([]);
  const [errorComerciantes, setErrorComerciantes] = useState('');
  const [intentoComerciantes, reintentarComerciantes] = useState(0);
  const [categoriaId, filtrarCategoria] = useState<string | null>(null);
  const [categoriasAbiertas, setCategoriasAbiertas] = useState(() => matchMedia('(min-width: 651px)').matches);
  const [error, setError] = useState(false);
  const [enlacePuestoNoDisponible, setEnlacePuestoNoDisponible] = useState(false);
  const [intento, reintentar] = useState(0);
  const [listo, setListo] = useState(false);
  const [nivel, setNivel] = useState(() => nivelMapa(ZOOM_INICIAL));
  const [dia, setDia] = useState('');
  const [seleccion, seleccionar] = useState<{ mercado: string; puesto?: string } | null>(null);
  const [ahora, setAhora] = useState(() => new Date());
  const puntoCercania = cercaDeMi ? referencia?.punto : undefined;
  const origenDistancia = referencia?.punto ?? catedralGuadalajara;
  const resultados = useMemo(() => {
    return (mercados ?? [])
      .filter(m => !dia || m.tianguis.dias.includes(dia))
      .map(mercado => ({
        mercado,
        distancia: turf.distance(origenDistancia, turf.pointOnFeature(mercado.mancha), { units: 'kilometers' })
      }))
      .filter(r => !cercaDeMi || r.distancia <= RADIO_CERCANIA_KM)
      .sort((a, b) => a.distancia - b.distancia || a.mercado.tianguis.nombre.localeCompare(b.mercado.tianguis.nombre, 'es'));
  }, [mercados, dia, origenDistancia, cercaDeMi]);
  const visibles = useMemo(() => resultados.map(r => r.mercado), [resultados]);
  const porId = useMemo(() => new Map(visibles.map(m => [m.tianguis.id, m])), [visibles]);
  const mercadoActual = seleccion ? porId.get(seleccion.mercado) : undefined;
  const mercadoActivoId = mercadoActual?.tianguis.id;
  const ubicacionDelTianguis = ubicacionInterior?.tianguisId === mercadoActivoId ? ubicacionInterior : null;
  const siguiendoUbicacion = !!ubicacionDelTianguis && ubicacionDelTianguis.estado !== 'error';
  const posicionEnVivo = ubicacionDelTianguis?.estado === 'activa' ? ubicacionDelTianguis : null;

  function alternarUbicacionInterior() {
    if (!mercadoActivoId) return;
    if (siguiendoUbicacion) {
      setUbicacionInterior(null);
      return;
    }
    if (!window.isSecureContext || !navigator.geolocation) {
      setUbicacionInterior({ tianguisId: mercadoActivoId, estado: 'error', mensaje: 'Para usar tu ubicación, abre la aplicación por HTTPS en un navegador compatible.' });
      return;
    }
    if (nivel !== 'puestos') acercar(mercadoActivoId, 'puestos');
    setUbicacionInterior({ tianguisId: mercadoActivoId, estado: 'buscando' });
  }

  useEffect(() => {
    setUbicacionInterior(actual => actual?.tianguisId === mercadoActivoId ? actual : null);
  }, [mercadoActivoId]);

  useEffect(() => {
    if (!mercadoActivoId || !siguiendoUbicacion) return;
    let vigente = true;
    const seguimiento = navigator.geolocation.watchPosition(({ coords }) => {
      if (!vigente) return;
      const { longitude, latitude, accuracy } = coords;
      if (![longitude, latitude, accuracy].every(Number.isFinite) || accuracy < 0) return;
      setUbicacionInterior({
        tianguisId: mercadoActivoId, estado: 'activa', punto: [longitude, latitude], precision: accuracy
      });
    }, error => {
      if (!vigente) return;
      const mensaje = error.code === 1 ? 'El navegador no dio permiso de ubicación.'
        : 'Por el momento no se pudo obtener tu ubicación. Puedes intentar de nuevo.';
      setUbicacionInterior({ tianguisId: mercadoActivoId, estado: 'error', mensaje });
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
    return () => {
      vigente = false;
      navigator.geolocation.clearWatch(seguimiento);
    };
  }, [mercadoActivoId, siguiendoUbicacion]);

  useEffect(() => {
    panelRef.current?.scrollTo({ top: 0 });
    if (mercadoActivoId && matchMedia('(max-width: 650px)').matches) setCategoriasAbiertas(true);
  }, [mercadoActivoId]);
  const puestoActual = mercadoActual?.puestos.find(p => p.puesto.id === seleccion?.puesto);
  const categorias = useMemo(() => categoriasDelMapa(mercadoActual ? [mercadoActual] : visibles), [mercadoActual, visibles]);
  const categoriaActiva = categorias.some(c => c.id === categoriaId) ? categoriaId : null;
  const comerciantesActuales = mercadoActual
    ? comerciantes.filter(c => c.tianguis_id === mercadoActual.tianguis.id) : [];
  const asignacionActual = puestoActual && comerciantesActuales.find(c => c.puesto_ids.includes(puestoActual.puesto.id));
  const otrosMercados = (mercados ?? []).filter(m => asignacionActual?.otros_tianguis?.includes(m.tianguis.id));


  function marcarPunto(activo: boolean) {
    eligiendoPunto.current = activo;
    setMarcando(activo);
  }

  function aplicarReferencia(punto: Coordenada, origen: ReferenciaVisitante['origen']) {
    solicitudUbicacion.current++;
    marcarPunto(false);
    setUbicando(false);
    setAvisoUbicacion('');
    setReferencia({ punto, origen });
    seleccionar(null);
    filtrarCategoria(null);
  }

  function usarMiUbicacion() {
    marcarPunto(false);
    setAvisoUbicacion('');
    if (!navigator.geolocation) {
      setAvisoUbicacion('Este navegador no ofrece ubicación aquí. Marca un punto en el mapa.');
      return;
    }
    const solicitud = ++solicitudUbicacion.current;
    setUbicando(true);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (solicitud === solicitudUbicacion.current) {
        aplicarReferencia([coords.longitude, coords.latitude], 'dispositivo');
      }
    }, error => {
      if (solicitud !== solicitudUbicacion.current) return;
      setUbicando(false);
      setAvisoUbicacion(error.code === 1
        ? 'El navegador no dio permiso de ubicación. Puedes marcar un punto en el mapa.'
        : 'No se pudo obtener tu ubicación. Puedes marcar un punto en el mapa.');
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
  }

  function iniciarPuntoManual() {
    solicitudUbicacion.current++;
    setUbicando(false);
    setAvisoUbicacion('');
    marcarPunto(true);
    seleccionar(null);
  }

  function verTodos(restablecerDia = false) {
    quitarPuestoDeLaUrl();
    setEnlacePuestoNoDisponible(false);
    solicitudUbicacion.current++;
    marcarPunto(false);
    setUbicando(false);
    setAvisoUbicacion('');
    seleccionar(null);
    filtrarCategoria(null);
    setCercaDeMi(false);
    if (restablecerDia) setDia('');
    const mapa = mapaRef.current;
    if (mapa && !cercaDeMi && !(restablecerDia && dia)) {
      centrar(mapa, visibles, 'general', undefined, pitchElegido.current);
    }
  }

  useEffect(() => {
    let vigente = true;
    void cargarMercados().then(datos => {
      if (vigente) setMercados(datos);
    }).catch(() => {
      if (vigente) setError(true);
    });
    return () => { vigente = false; };
  }, [intento]);

  useEffect(() => {
    let vigente = true;
    setErrorComerciantes('');
    async function cargarComerciantes() {
      try {
        const { data, error } = await supabase.rpc('cargar_comerciantes_visitante');
        if (!vigente) return;
        if (error || !Array.isArray(data)) {
          setErrorComerciantes(mensajeComerciantes(error?.code));
          return;
        }
        setComerciantes(data);
      } catch {
        if (vigente) setErrorComerciantes(mensajeComerciantes());
      }
    }
    void cargarComerciantes();
    return () => { vigente = false; };
  }, [intentoComerciantes]);

  useEffect(() => {
    if (!contenedor.current) return;
    const mapa = new MapLibreMap({
      container: contenedor.current,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: centroGuadalajara, zoom: ZOOM_INICIAL, pitch: 0, maxPitch: PITCH_INICIAL, bearing: 0
    });
    mapaRef.current = mapa;
    mapa.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    mapa.doubleClickZoom.disable();
    const resize = new ResizeObserver(() => mapa.resize());
    resize.observe(contenedor.current);
    mapa.on('zoom', () => setNivel(nivelMapa(mapa.getZoom())));
    mapa.on('pitchend', () => setVistaInclinada(mapa.getPitch() > 1));
    mapa.on('load', () => {
      aplicarEstiloMapaVisitante(mapa);
      ajusteCallesRef.current = crearAjusteCalles(mapa);
      mapa.addSource('mercados-publicos', { type: 'geojson', data: turf.featureCollection([]) });
      mapa.addSource('puestos-publicos', { type: 'geojson', data: turf.featureCollection([]) });
      mapa.addSource('toldos-publicos', { type: 'geojson', data: turf.featureCollection([]) });
      mapa.addSource(FUENTE_PRECISION, { type: 'geojson', data: turf.featureCollection([]) });
      const bajoEtiquetas = mapa.getLayer('waterway_line_label') ? 'waterway_line_label' : undefined;
      mapa.addLayer({
        id: 'visitante-sombra', type: 'line', source: 'mercados-publicos', minzoom: ZOOM_MANCHA,
        layout: { 'line-join': 'round' },
        paint: { 'line-width': 8, 'line-blur': 4, 'line-color': '#58394B', 'line-opacity': 0.18 }
      }, bajoEtiquetas);
      mapa.addLayer({
        id: CAPAS_MANCHA[0], type: 'fill', source: 'mercados-publicos', minzoom: ZOOM_MANCHA,
        paint: { 'fill-color': ['get', 'color'], 'fill-opacity': ['interpolate', ['linear'], ['zoom'], ZOOM_MANCHA, 0.20, ZOOM_PUESTOS, 0.16, 22, 0.13] }
      }, bajoEtiquetas);
      mapa.addLayer({
        id: CAPAS_MANCHA[1], type: 'line', source: 'mercados-publicos',
        minzoom: ZOOM_MANCHA, maxzoom: ZOOM_PUESTOS,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': 2.4, 'line-opacity': 0.88, 'line-dasharray': [2.1, 1.65] }
      }, bajoEtiquetas);
      mapa.addLayer({
        id: 'visitante-contorno-puestos', type: 'line', source: 'mercados-publicos', minzoom: ZOOM_PUESTOS,
        layout: { 'line-join': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': 1.7, 'line-opacity': 0.67 }
      }, bajoEtiquetas);
      for (const id of CAPAS_ONDA) {
        mapa.addLayer({
          id, type: 'line', source: 'mercados-publicos',
          minzoom: ZOOM_MANCHA, maxzoom: ZOOM_PUESTOS, layout: { 'line-join': 'round' },
          paint: {
            'line-color': ['get', 'color'], 'line-width': 2.24, 'line-blur': 0.7, 'line-opacity': 0,
            'line-offset-transition': { duration: 0 }, 'line-opacity-transition': { duration: 0 }
          }
        }, bajoEtiquetas);
      }
      mapa.addLayer({
        id: FUENTE_PRECISION, type: 'fill', source: FUENTE_PRECISION,
        paint: { 'fill-color': '#2886C4', 'fill-opacity': 0.18 }
      }, bajoEtiquetas);
      mapa.addLayer({
        id: `${FUENTE_PRECISION}-borde`, type: 'line', source: FUENTE_PRECISION,
        paint: { 'line-color': '#2877B8', 'line-opacity': 0.55, 'line-width': 1.25 }
      }, bajoEtiquetas);
      mapa.addLayer({
        id: 'visitante-puestos', type: 'fill', source: 'puestos-publicos', minzoom: ZOOM_PUESTOS,
        paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.30 }
      });
      mapa.addLayer({
        id: 'visitante-puestos-borde', type: 'line', source: 'puestos-publicos', minzoom: ZOOM_PUESTOS,
        paint: { 'line-color': '#FFFFFF', 'line-width': 1, 'line-opacity': 0.60 }
      });
      mapa.addLayer({
        id: CAPA_TOLDOS, type: 'fill-extrusion', source: 'toldos-publicos', minzoom: ZOOM_PUESTOS,
        paint: {
          'fill-extrusion-color': ['get', 'color'],
          'fill-extrusion-base': ['get', 'base'],
          'fill-extrusion-height': ['get', 'altura'],
          'fill-extrusion-vertical-gradient': true
        }
      });
      techosRef.current = crearCapaTechos(mapa, ZOOM_PUESTOS);
      mapa.addLayer(techosRef.current.capa);
      mapa.addLayer({
        id: 'visitante-puesto-seleccionado', type: 'line', source: 'puestos-publicos',
        minzoom: ZOOM_PUESTOS, filter: ['==', ['get', 'puestoId'], ''],
        paint: { 'line-color': '#98204B', 'line-width': 2.25, 'line-opacity': 0.95 }
      });
      mapa.on('click', e => {
        if (eligiendoPunto.current) {
          aplicarReferencia([e.lngLat.wrap().lng, e.lngLat.lat], 'manual');
          return;
        }
        const propiedades = mapa.queryRenderedFeatures(e.point, { layers: CAPAS_PUESTOS })[0]?.properties;
        if (typeof propiedades?.tianguisId === 'string' && typeof propiedades.puestoId === 'string') {
          seleccionar({ mercado: propiedades.tianguisId, puesto: propiedades.puestoId });
        }
      });
      setListo(true);
    });
    return () => {
      solicitudUbicacion.current++;
      resize.disconnect();
      mapaRef.current = null;
      techosRef.current = null;
      ajusteCallesRef.current = null;
      mapa.remove();
    };
  }, []);

  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa || !listo || !mercados) return;
    const manchas = mapa.getSource<GeoJSONSource>('mercados-publicos');
    const puestos = mapa.getSource<GeoJSONSource>('puestos-publicos');
    const toldos = mapa.getSource<GeoJSONSource>('toldos-publicos');
    void toldos?.setData(turf.featureCollection(visibles.flatMap(m => m.puestos.flatMap(p => p.cubiertas))));
    void manchas?.setData(turf.featureCollection(visibles.map(({ mancha, tianguis }) =>
      turf.feature(mancha.geometry, { ...mancha.properties, color: colorTianguis(tianguis) }))));
    void puestos?.setData(turf.featureCollection(visibles.flatMap(m => m.puestos.map(p => p.figura))));
    centrar(mapa, visibles, 'general', puntoCercania, pitchElegido.current);
  }, [listo, mercados, visibles, puntoCercania]);

  useEffect(() => {
    const mapa = mapaRef.current;
    const id = puestoCompartidoPendiente.current;
    if (!mapa || !listo || !mercados || id === null) return;
    puestoCompartidoPendiente.current = null;
    for (const mercado of mercados) {
      const puesto = mercado.puestos.find(p => p.puesto.id === id);
      if (!puesto) continue;
      seleccionar({ mercado: mercado.tianguis.id, puesto: id });
      enfocarPuesto(mapa, puesto, pitchElegido.current);
      return;
    }
    setEnlacePuestoNoDisponible(true);
  }, [listo, mercados]);

  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa || !listo || !referencia || (siguiendoUbicacion && referencia.origen === 'dispositivo')) return;
    const etiqueta = document.createElement('span');
    etiqueta.className = 'visitante-referencia';
    etiqueta.dataset.origen = referencia.origen;
    etiqueta.textContent = referencia.origen === 'dispositivo' ? 'Estás aquí' : 'Punto de referencia';
    const marcador = new Marker({ element: etiqueta, anchor: 'left' }).setLngLat(referencia.punto).addTo(mapa);
    return () => { marcador.remove(); };
  }, [listo, referencia, siguiendoUbicacion]);

  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa || !listo) return;
    const circulo = posicionEnVivo
      ? [turf.circle(posicionEnVivo.punto, Math.max(1, posicionEnVivo.precision), { units: 'meters', steps: 48 })]
      : [];
    void mapa.getSource<GeoJSONSource>(FUENTE_PRECISION)?.setData(turf.featureCollection(circulo));
    if (!posicionEnVivo) return;

    const punto = document.createElement('span');
    punto.className = 'visitante-posicion-gps';
    const etiqueta = document.createElement('span');
    etiqueta.className = 'visitante-posicion-gps-etiqueta';
    etiqueta.textContent = 'Estás aquí';
    punto.append(etiqueta);
    const marcador = new Marker({ element: punto, anchor: 'center' }).setLngLat(posicionEnVivo.punto).addTo(mapa);
    return () => { marcador.remove(); };
  }, [listo, posicionEnVivo]);

  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa || !listo) return;
    const color: ExpressionSpecification = categoriaActiva === null ? ['get', 'color']
      : ['case', ['==', ['get', 'categoriaId'], categoriaActiva], ['get', 'color'], '#B9BEB8'];
    const acabado: ExpressionSpecification = ['match', ['get', 'acabado'],
      'poste', '#625849', 'mostrador', '#946D4D', 'tablero', '#CEAC7C', color];
    const colorVolumen: ExpressionSpecification = categoriaActiva === null ? acabado
      : ['case', ['==', ['get', 'categoriaId'], categoriaActiva], acabado, '#B9BEB8'];
    mapa.setPaintProperty(CAPA_TOLDOS, 'fill-extrusion-color', colorVolumen);
    mapa.setPaintProperty('visitante-puestos', 'fill-color', color);
    techosRef.current?.actualizar(visibles.flatMap(m => m.puestos.flatMap(p => p.techos)), categoriaActiva);
  }, [listo, categoriaActiva, visibles]);

  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa || !listo) return;
    mapa.setFilter('visitante-puesto-seleccionado', ['==', ['get', 'puestoId'], puestoActual?.puesto.id ?? '']);
    if (!puestoActual || nivel !== 'puestos') return;
    const [lng, lat] = turf.pointOnFeature(puestoActual.figura).geometry.coordinates;
    const etiqueta = document.createElement('span');
    etiqueta.className = 'visitante-etiqueta-puesto';
    etiqueta.textContent = puestoActual.puesto.nombreComercial?.trim() || 'Puesto comercial';
    etiqueta.setAttribute('aria-hidden', 'true');
    const marcador = new Marker({ element: etiqueta, anchor: 'bottom', offset: [0, -22] })
      .setLngLat([lng, lat]).addTo(mapa);
    return () => { marcador.remove(); };
  }, [listo, puestoActual, nivel]);

  const anchoSeleccionado = mercadoActual?.anchoVisual;
  useEffect(() => {
    const mapa = mapaRef.current;
    const aplicar = ajusteCallesRef.current;
    if (!mapa || !listo || !aplicar) return;

    const centros = visibles.map(m => ({
      punto: turf.pointOnFeature(m.mancha),
      ancho: m.anchoVisual
    }));

    const ajustar = () => {
      if (anchoSeleccionado !== undefined || centros.length <= 1 || mapa.getZoom() < ZOOM_MANCHA) {
        aplicar(anchoSeleccionado ?? (centros.length === 1 ? centros[0].ancho : ANCHO_VISUAL_INICIAL));
        return;
      }

      const centro = mapa.getCenter().toArray();
      let menorDistancia = Infinity;
      let ancho = ANCHO_VISUAL_INICIAL;
      for (const candidato of centros) {
        const distancia = turf.distance(centro, candidato.punto);
        if (distancia < menorDistancia) {
          menorDistancia = distancia;
          ancho = candidato.ancho;
        }
      }
      aplicar(ancho);
    };

    ajustar();
    mapa.on('moveend', ajustar);
    return () => { mapa.off('moveend', ajustar); };
  }, [listo, visibles, anchoSeleccionado]);

  useEffect(() => {
    if (!seleccion) return;
    setAhora(new Date());
    const reloj = window.setInterval(() => setAhora(new Date()), 5000);
    return () => window.clearInterval(reloj);
  }, [seleccion]);

  function acercar(id: string, vista: 'mancha' | 'puestos') {
    const mapa = mapaRef.current;
    const mercado = porId.get(id);
    if (!mapa || !mercado) return;
    seleccionar({ mercado: id });
    if (vista === 'puestos' && mercado.puestos.length === 0) {
      if (mapa.getZoom() < ZOOM_MANCHA) centrar(mapa, [mercado], 'mancha', undefined, pitchElegido.current);
      return;
    }
    centrar(mapa, [mercado], vista, undefined, pitchElegido.current);
  }

  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa || !listo) return;
    return vincularInteraccionTianguis(mapa, {
      mercados: new Map(visibles.map(m => [m.tianguis.id, m.tianguis])),
      capasMancha: CAPAS_MANCHA,
      capasPuestos: CAPAS_PUESTOS,
      permiteFicha: () => !eligiendoPunto.current,
      entrarMancha: id => acercar(id, 'mancha'),
      entrarPuestos: id => acercar(id, 'puestos')
    });
  }, [listo, visibles, porId]);

  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa || !listo || nivel !== 'manchas' || !visibles.length) return;

    const movimiento = window.matchMedia('(prefers-reduced-motion: reduce)');
    const inicio = performance.now();
    let cuadro = 0;
    let ultimo = -Infinity;

    function animar(ahora: number) {
      if (ahora - ultimo >= 32) {
        CAPAS_ONDA.forEach((id, indice) => {
          const fase = ((ahora - inicio) / 2300 + indice * 0.5) % 1;
          mapa?.setPaintProperty(id, 'line-offset', -2 - 17 * fase);
          mapa?.setPaintProperty(id, 'line-opacity', 0.60 * (1 - fase) ** 1.4);
        });
        ultimo = ahora;
      }
      cuadro = requestAnimationFrame(animar);
    }

    function actualizarMovimiento() {
      cancelAnimationFrame(cuadro);
      if (movimiento.matches) {
        CAPAS_ONDA.forEach((id, indice) => {
          mapa?.setPaintProperty(id, 'line-offset', -4);
          mapa?.setPaintProperty(id, 'line-opacity', indice === 0 ? 0.35 : 0);
        });
      } else {
        ultimo = -Infinity;
        cuadro = requestAnimationFrame(animar);
      }
    }

    actualizarMovimiento();
    movimiento.addEventListener('change', actualizarMovimiento);
    return () => {
      cancelAnimationFrame(cuadro);
      movimiento.removeEventListener('change', actualizarMovimiento);
    };
  }, [listo, nivel, visibles.length]);

  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa || !listo || nivel === 'puestos') return;
    const intermedio = nivel === 'manchas';
    const pines = visibles.map(({ tianguis: t, mancha, puestos }) => {
      const [lng, lat] = turf.pointOnFeature(mancha).geometry.coordinates;
      const boton = document.createElement('button');
      boton.className = intermedio
        ? 'pin-tianguis visitante-pin visitante-pin-contorno'
        : 'pin-tianguis visitante-pin';
      boton.style.setProperty('--pin-color', colorTianguis(t));
      if (intermedio) {
        const nombre = document.createElement('span');
        nombre.className = 'visitante-nombre-tianguis';
        nombre.textContent = t.nombre;
        nombre.setAttribute('aria-hidden', 'true');
        boton.append(nombre);
      }
      boton.type = 'button';
      boton.dataset.tianguisId = t.id;
      boton.setAttribute('aria-label', intermedio
        ? puestos.length ? `Ver puestos de ${t.nombre}` : `Ver ficha de ${t.nombre}`
        : `Acercar a ${t.nombre}`);
      boton.addEventListener('click', e => {
        e.stopPropagation();
        if (eligiendoPunto.current) aplicarReferencia([lng, lat], 'manual');
        else if (!intermedio) acercar(t.id, 'mancha');
        else if (e.detail === 0 && puestos.length) acercar(t.id, 'puestos');
        else seleccionar({ mercado: t.id });
      });
      if (intermedio && puestos.length) boton.addEventListener('dblclick', e => {
        e.stopPropagation();
        if (!eligiendoPunto.current) acercar(t.id, 'puestos');
      });
      return new Marker({ element: boton, anchor: 'center' }).setLngLat([lng, lat]).addTo(mapa);
    });
    return () => pines.forEach(pin => pin.remove());
  }, [listo, nivel, visibles, porId]);

  function verComerciante(mercado: Mercado, comerciante: ComercianteVisitante) {
    const mapa = mapaRef.current;
    const puesto = mercado.puestos.find(p => comerciante.puesto_ids.includes(p.puesto.id));
    if (!mapa || !puesto) return;
    filtrarCategoria(null);
    seleccionar({ mercado: mercado.tianguis.id, puesto: puesto.puesto.id });
    enfocarPuesto(mapa, puesto, pitchElegido.current);
  }

  const disponibilidad = mercadoActual && puestoActual &&
    disponibilidadPuesto(mercadoActual.tianguis, puestoActual.puesto, ahora);
  const localidad = [mercadoActual?.tianguis.colonia, mercadoActual?.tianguis.municipio]
    .map(texto => texto?.trim()).filter(Boolean).join(', ');
  const totalPuestos = mercadoActual?.puestos.length ?? 0;
  const mercadoAbierto = mercadoActual && tianguisAbierto(mercadoActual.tianguis, ahora);
  return <main className="vista-visitante">
    <style>{estilosMapaTianguis}</style>
    <aside ref={panelRef} className={`visitante-panel${mercadoActual ? ' visitante-panel-en-tianguis' : ''}`}>
      {!mercadoActual && <>
        <h1>Marchantitos</h1>
        {enlacePuestoNoDisponible && <p role="status">El puesto de este enlace ya no está disponible en el mapa.</p>}
        <div className="visitante-filtros">
          <label htmlFor="dia-visitante">Día</label>
          <select id="dia-visitante" value={dia} onChange={e => { setDia(e.target.value); seleccionar(null); filtrarCategoria(null); }}>
            <option value="">Todos los días</option>
            {DIAS.map(d => <option key={d}>{d}</option>)}
          </select>
          <button type="button" disabled={!listo || (!cercaDeMi && !visibles.length)} onClick={() => verTodos()}>
            Ver todos
          </button>
        </div>
        <section className="visitante-ubicacion" aria-label="Buscar por ubicación">
          <div className="visitante-ubicacion-acciones">
            <button type="button" disabled={!listo || ubicando} onClick={usarMiUbicacion}>
              {ubicando ? 'Buscando ubicación…' : 'Usar mi ubicación'}
            </button>
            <button type="button" disabled={!listo} aria-pressed={marcando}
              onClick={marcando ? () => marcarPunto(false) : iniciarPuntoManual}>
              {marcando ? 'Cancelar' : 'Marcar en mapa'}
            </button>
          </div>
          {marcando && <div className="visitante-punto-manual">
            <p role="status">Elige un punto en el mapa o mueve el mapa y usa su centro.</p>
            <button type="button" onClick={() => {
              const centro = mapaRef.current?.getCenter().wrap();
              if (centro) aplicarReferencia([centro.lng, centro.lat], 'manual');
            }}>Usar centro del mapa</button>
          </div>}
          {avisoUbicacion && <p role="status">{avisoUbicacion}</p>}
          {referencia && !cercaDeMi && <button type="button" onClick={() => {
            setCercaDeMi(true);
            seleccionar(null);
            filtrarCategoria(null);
          }}>Cerca de mí ({RADIO_CERCANIA_KM} km)</button>}
        </section>
        {error
          ? <section role="alert"><p>No se pudo cargar el mapa.</p>
            <button type="button" onClick={() => { setError(false); reintentar(n => n + 1); }}>Reintentar</button></section>
          : !mercados ? <p role="status">Cargando tianguis…</p>
          : <section className="visitante-cercanos" aria-label="Tianguis por cercanía">
            <h2>{cercaDeMi ? `A ${RADIO_CERCANIA_KM} km o menos` : 'Todos los tianguis'}</h2>
            <p className="visitante-distancia-origen">Distancia en línea recta {referencia?.origen === 'dispositivo'
              ? 'desde tu ubicación' : referencia?.origen === 'manual'
              ? 'desde el punto que marcaste' : 'desde el Centro de Guadalajara'}.</p>
            {!resultados.length
              ? <p role="status">{cercaDeMi
                ? dia ? 'Sin tianguis cercanos para este día.' : 'Sin tianguis en esta zona.'
                : dia ? 'Sin tianguis para este día.' : 'Aún no hay tianguis publicados.'}</p>
              : <ul aria-label="Tianguis por distancia">
                {resultados.map(({ mercado, distancia }) => <li key={mercado.tianguis.id}>
                  <button type="button" disabled={!listo}
                    onClick={() => acercar(mercado.tianguis.id, 'mancha')}>
                    <strong>{mercado.tianguis.nombre}</strong>
                    <span>{formatoKm.format(distancia)} km</span>
                    <small>{mercado.tianguis.dias.join(', ')} · {horario(mercado.tianguis)}</small>
                  </button>
                </li>)}
              </ul>}
          </section>}
      </>}
      {mercadoActual && <button type="button" className="visitante-salir-tianguis" onClick={() => verTodos(true)}>
        <span aria-hidden="true">←</span> Volver a todos los tianguis
      </button>}
      {mercadoActual && <section className="visitante-ficha visitante-ficha-tianguis" aria-label="Ficha del tianguis">
        <div className="visitante-encabezado">
          <h2>{mercadoActual.tianguis.nombre}</h2>
          <span className={`mini-estado ${mercadoAbierto ? 'abierto' : 'cerrado'}`}>{mercadoAbierto ? 'Abierto' : 'Cerrado'}</span>
        </div>
        {localidad && <p>{localidad}</p>}
        <p>{mercadoActual.tianguis.dias.join(', ')} · {horario(mercadoActual.tianguis)}</p>
        {totalPuestos > 0
          ? <>
            <p><strong>{totalPuestos.toLocaleString('es-MX')}</strong> {totalPuestos === 1 ? 'puesto en el mapa' : 'puestos en el mapa'}</p>
            <div className="visitante-acciones-tianguis">
              <button type="button" className="visitante-boton-primario" onClick={() => acercar(mercadoActual.tianguis.id, 'puestos')}>{nivel === 'puestos' ? 'Centrar puestos' : 'Ver puestos'}</button>
              <button type="button" aria-pressed={siguiendoUbicacion} onClick={alternarUbicacionInterior}>
                {siguiendoUbicacion ? 'Detener ubicación' : 'Mostrar mi ubicación'}
              </button>
              {posicionEnVivo && <button type="button" onClick={() => mapaRef.current?.easeTo({ center: posicionEnVivo.punto })}>Centrar en mí</button>}
            </div>
            {ubicacionDelTianguis?.estado === 'buscando' && <p role="status">Buscando tu ubicación…</p>}
            {ubicacionDelTianguis?.estado === 'error' && <p role="status">{ubicacionDelTianguis.mensaje}</p>}
          </>
          : <p>Este tianguis aún no tiene plano de puestos.</p>}
      </section>}
      {categorias.length > 0 && <details className="visitante-ficha visitante-catalogo"
        open={categoriasAbiertas} onToggle={e => setCategoriasAbiertas(e.currentTarget.open)}>
        <summary>Categorías</summary>
        <ul aria-label="Categorías de puestos">
          {categorias.map(c => <li key={c.id}>
            <button type="button" aria-pressed={categoriaActiva === c.id}
              onClick={() => filtrarCategoria(categoriaActiva === c.id ? null : c.id)}>
              <span className="visitante-categoria-color" style={{ backgroundColor: c.color }} aria-hidden="true" />
              <span>{c.nombre}</span>
              <small aria-label={`${c.cantidad} puestos`}>{c.cantidad}</small>
            </button>
          </li>)}
        </ul>
        {categoriaActiva !== null && <button type="button" onClick={() => filtrarCategoria(null)}>Quitar filtro</button>}
      </details>}
      {mercadoActual && comerciantesActuales.length > 0 && <details key={mercadoActual.tianguis.id}
        className="visitante-ficha visitante-catalogo"
        onToggle={e => {
          const panel = panelRef.current;
          const lista = e.currentTarget;
          if (!panel || !lista.open || !matchMedia('(max-width: 650px)').matches) return;
          panel.scrollTop += lista.getBoundingClientRect().top - panel.getBoundingClientRect().top - 8;
        }}>
        <summary>Comerciantes <small>{comerciantesActuales.length}</small></summary>
        <ul aria-label="Comerciantes registrados">
          {comerciantesActuales.map(c => <li key={c.puesto_ids[0]}>
            <button type="button" onClick={() => verComerciante(mercadoActual, c)}>
              <span>{c.nombre}</span>
              <small>{c.puesto_ids.length === 1 ? '1 puesto' : `${c.puesto_ids.length} puestos`}</small>
            </button>
          </li>)}
        </ul>
      </details>}
      {mercadoActual && errorComerciantes && <section className="visitante-ficha" aria-label="Comerciantes">
        <p role="status">{errorComerciantes}</p>
        <button type="button" onClick={() => reintentarComerciantes(n => n + 1)}>Reintentar lista</button>
      </section>}
    </aside>
    <div className={`visitante-escena${marcando ? ' visitante-escena-marcando' : ''}`}>
      <div className="map-container visitante-mapa" ref={contenedor} aria-label="Mapa de tianguis" />
      <div className="visitante-controles-mapa">
        <div className="visitante-control-vista" role="group" aria-label="Inclinación del mapa">
          <button type="button" aria-pressed={!vistaInclinada} disabled={!listo} onClick={() => cambiarVista(false)}>Aérea</button>
          <button type="button" aria-pressed={vistaInclinada} disabled={!listo} onClick={() => cambiarVista(true)}>Perspectiva</button>
        </div>
        <div className="visitante-control-vista visitante-control-giro" role="group" aria-label="Orientación del mapa">
          <button type="button" aria-label="Girar a la izquierda" title="Girar a la izquierda" disabled={!listo} onClick={() => girarVista(-30)}>↶</button>
          <button type="button" aria-label="Volver al norte" disabled={!listo} onClick={() => mapaRef.current?.easeTo({ bearing: 0 })}>Norte</button>
          <button type="button" aria-label="Girar a la derecha" title="Girar a la derecha" disabled={!listo} onClick={() => girarVista(30)}>↷</button>
        </div>
      </div>
      {marcando && <span className="visitante-centro-mapa" aria-hidden="true">+</span>}
      {puestoActual && disponibilidad && <section className="visitante-ficha visitante-ficha-puesto" aria-label="Ficha del puesto">
        <div className="visitante-encabezado">
          <h2>{puestoActual.puesto.nombreComercial?.trim() || 'Puesto comercial'}</h2>
          <button type="button" onClick={() => {
            quitarPuestoDeLaUrl();
            seleccionar({ mercado: mercadoActual.tianguis.id });
          }}>Cerrar</button>
        </div>
        <a className="visitante-compartir-whatsapp" href={enlaceWhatsApp(mercadoActual, puestoActual)}
          target="_blank" rel="noopener noreferrer">Compartir por WhatsApp</a>
        <p className="visitante-puesto-categoria">
          <span className="visitante-categoria-color" style={{ backgroundColor: puestoActual.figura.properties.color }} aria-hidden="true" />
          {puestoActual.categoria?.nombre ?? 'Sin categoría'}
        </p>
        <p className={`mini-estado ${disponibilidad.estado}`}>{disponibilidad.texto}</p>
        {puestoActual.puesto.descripcionComercial && <p>{puestoActual.puesto.descripcionComercial}</p>}
        {!!puestoActual.puesto.productos?.length && <p>{puestoActual.puesto.productos.join(', ')}</p>}
        {puestoActual.puesto.aceptaTarjeta && <p>Acepta pagos con tarjeta</p>}
        {otrosMercados.length > 0 && <div className="visitante-otros-tianguis">
          <h3>También está en</h3>
          <ul>
            {otrosMercados.map(({ tianguis }) => <li key={tianguis.id}>
              <strong>{tianguis.nombre}</strong>
              <small>{tianguis.dias.join(', ')} · {horario(tianguis)}</small>
            </li>)}
          </ul>
        </div>}
      </section>}
    </div>
  </main>;
}
