import { useEffect, useMemo, useRef, useState } from 'react';
import { Map as MapLibreMap, Marker, NavigationControl, type GeoJSONSource, type ExpressionSpecification } from 'maplibre-gl';
import * as turf from '@turf/turf';
import { supabase } from './lib/supabase';
import { decodificar } from './lib/persistencia';
import { disponibilidadPuesto, prepararMapaVisitante } from './Editor';
import { crearCapaTechos } from './TechosVisitante';
import {
  crearAjusteCalles, ANCHO_VISUAL_INICIAL, estilosMapaTianguis, horarioCompletoValido, tianguisAbierto, nivelMapa,
  PITCH_INICIAL, vincularInteraccionTianguis, ZOOM_MANCHA, ZOOM_PUESTOS, type Coordenada
} from './mapaTianguis';
import './VistaVisitante.css';

type Mercados = ReturnType<typeof prepararMapaVisitante>;
type Mercado = Mercados[number];
const centroGuadalajara: Coordenada = [-103.3333, 20.7047];
const ZOOM_INICIAL = 12.6;
const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const CAPAS_MANCHA = ['visitante-mancha', 'visitante-contorno'];
const CAPA_TOLDOS = 'visitante-toldos';
const CAPAS_PUESTOS = [CAPA_TOLDOS, 'visitante-puestos', 'visitante-puestos-borde'];
type ComercianteVisitante = { tianguis_id: string; nombre: string; puesto_ids: string[] };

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

function centrar(mapa: MapLibreMap, mercados: Mercados, vista: 'general' | 'mancha' | 'puestos') {
  if (!mercados.length) return;
  const [oeste, sur, este, norte] = turf.bbox(turf.featureCollection(mercados.map(m => m.mancha)));
  const maximo = vista === 'general' ? 13.5 : vista === 'mancha' ? 15.5 : 18.5;
  const minimo = vista === 'general' ? mapa.getMinZoom() : vista === 'mancha' ? ZOOM_MANCHA : ZOOM_PUESTOS;
  const margen = Math.min(64, mapa.getCanvas().clientWidth / 8, mapa.getCanvas().clientHeight / 8);
  const opciones = { maxZoom: maximo, padding: margen, bearing: mapa.getBearing() };
  const camara = mapa.cameraForBounds([[oeste, sur], [este, norte]], opciones);
  mapa.flyTo({
    center: camara?.center ?? [(oeste + este) / 2, (sur + norte) / 2],
    zoom: Math.max(minimo, camara?.zoom ?? maximo),
    bearing: opciones.bearing,
    pitch: vista === 'puestos' ? 54 : mapa.getPitch()
  });
}

function horario(t: Mercado['tianguis']) {
  return horarioCompletoValido(t.apertura, t.cierre) ? `${t.apertura}–${t.cierre}` : 'Horario por definir';
}

export default function VistaVisitante() {
  const contenedor = useRef<HTMLDivElement>(null);
  const mapaRef = useRef<MapLibreMap | null>(null);
  const techosRef = useRef<ReturnType<typeof crearCapaTechos> | null>(null);
  const ajusteCallesRef = useRef<ReturnType<typeof crearAjusteCalles> | null>(null);
  const [mercados, setMercados] = useState<Mercados | null>(null);
  const [comerciantes, setComerciantes] = useState<ComercianteVisitante[]>([]);
  const [errorComerciantes, setErrorComerciantes] = useState('');
  const [intentoComerciantes, reintentarComerciantes] = useState(0);
  const [categoriaId, filtrarCategoria] = useState<string | null>(null);
  const [categoriasAbiertas, setCategoriasAbiertas] = useState(() => matchMedia('(min-width: 651px)').matches);
  const [error, setError] = useState(false);
  const [intento, reintentar] = useState(0);
  const [listo, setListo] = useState(false);
  const [nivel, setNivel] = useState(() => nivelMapa(ZOOM_INICIAL));
  const [dia, setDia] = useState('');
  const [seleccion, seleccionar] = useState<{ mercado: string; puesto?: string } | null>(null);
  const [ahora, setAhora] = useState(() => new Date());
  const visibles = useMemo(() => (mercados ?? []).filter(m => !dia || m.tianguis.dias.includes(dia)), [mercados, dia]);
  const porId = useMemo(() => new Map(visibles.map(m => [m.tianguis.id, m])), [visibles]);
  const mercadoActual = seleccion ? porId.get(seleccion.mercado) : undefined;
  const puestoActual = mercadoActual?.puestos.find(p => p.puesto.id === seleccion?.puesto);
  const categorias = useMemo(() => categoriasDelMapa(mercadoActual ? [mercadoActual] : visibles), [mercadoActual, visibles]);
  const categoriaActiva = categorias.some(c => c.id === categoriaId) ? categoriaId : null;
  const comerciantesActuales = mercadoActual
    ? comerciantes.filter(c => c.tianguis_id === mercadoActual.tianguis.id) : [];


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
      center: centroGuadalajara, zoom: ZOOM_INICIAL, pitch: PITCH_INICIAL, maxPitch: PITCH_INICIAL, bearing: -20
    });
    mapaRef.current = mapa;
    mapa.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');
    mapa.doubleClickZoom.disable();
    const resize = new ResizeObserver(() => mapa.resize());
    resize.observe(contenedor.current);
    mapa.on('zoom', () => setNivel(nivelMapa(mapa.getZoom())));
    mapa.on('load', () => {
      ajusteCallesRef.current = crearAjusteCalles(mapa);
      mapa.addSource('mercados-publicos', { type: 'geojson', data: turf.featureCollection([]) });
      mapa.addSource('puestos-publicos', { type: 'geojson', data: turf.featureCollection([]) });
      mapa.addSource('toldos-publicos', { type: 'geojson', data: turf.featureCollection([]) });
      mapa.addLayer({
        id: 'visitante-sombra', type: 'line', source: 'mercados-publicos', minzoom: ZOOM_MANCHA,
        layout: { 'line-join': 'round' },
        paint: { 'line-width': 8, 'line-blur': 4, 'line-color': '#243B39', 'line-opacity': 0.18 }
      });
      mapa.addLayer({
        id: CAPAS_MANCHA[0], type: 'fill', source: 'mercados-publicos', minzoom: ZOOM_MANCHA,
        paint: { 'fill-color': '#61BB99', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0.29, 17, 0.20, 22, 0.16] }
      });
      mapa.addLayer({
        id: CAPAS_MANCHA[1], type: 'line', source: 'mercados-publicos', minzoom: ZOOM_MANCHA,
        paint: { 'line-color': '#16876B', 'line-width': 2, 'line-opacity': 0.85 }
      });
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
        paint: { 'line-color': '#155D48', 'line-width': 2.25, 'line-opacity': 0.95 }
      });
      mapa.on('click', e => {
        const propiedades = mapa.queryRenderedFeatures(e.point, { layers: CAPAS_PUESTOS })[0]?.properties;
        if (typeof propiedades?.tianguisId === 'string' && typeof propiedades.puestoId === 'string') {
          seleccionar({ mercado: propiedades.tianguisId, puesto: propiedades.puestoId });
        }
      });
      setListo(true);
    });
    return () => {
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
    void manchas?.setData(turf.featureCollection(visibles.map(m => m.mancha)));
    void puestos?.setData(turf.featureCollection(visibles.flatMap(m => m.puestos.map(p => p.figura))));
    centrar(mapa, visibles, 'general');
  }, [listo, mercados, visibles]);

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
      if (mapa.getZoom() < ZOOM_MANCHA) centrar(mapa, [mercado], 'mancha');
      return;
    }
    centrar(mapa, [mercado], vista);
  }

  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa || !listo) return;
    return vincularInteraccionTianguis(mapa, {
      mercados: new Map(visibles.map(m => [m.tianguis.id, m.tianguis])),
      capasMancha: CAPAS_MANCHA,
      capasPuestos: CAPAS_PUESTOS,
      permiteFicha: () => true,
      entrarMancha: id => acercar(id, 'mancha'),
      entrarPuestos: id => acercar(id, 'puestos')
    });
  }, [listo, visibles, porId]);

  useEffect(() => {
    const mapa = mapaRef.current;
    if (!mapa || !listo || nivel !== 'pins') return;
    const pines = visibles.map(({ tianguis: t, mancha }) => {
      const [lng, lat] = turf.pointOnFeature(mancha).geometry.coordinates;
      const boton = document.createElement('button');
      boton.className = 'pin-tianguis pin-tianguis-activo';
      boton.type = 'button';
      boton.dataset.tianguisId = t.id;
      boton.setAttribute('aria-label', `Acercar a ${t.nombre}`);
      boton.addEventListener('click', e => {
        e.stopPropagation();
        acercar(t.id, 'mancha');
      });
      return new Marker({ element: boton, anchor: 'center' }).setLngLat([lng, lat]).addTo(mapa);
    });
    return () => pines.forEach(pin => pin.remove());
  }, [listo, nivel, visibles, porId]);

  function verComerciante(mercado: Mercado, comerciante: ComercianteVisitante) {
    const mapa = mapaRef.current;
    const puesto = mercado.puestos.find(p => comerciante.puesto_ids.includes(p.puesto.id));
    if (!mapa || !puesto) return;
    const [lng, lat] = turf.pointOnFeature(puesto.figura).geometry.coordinates;
    filtrarCategoria(null);
    seleccionar({ mercado: mercado.tianguis.id, puesto: puesto.puesto.id });
    mapa.easeTo({ center: [lng, lat], zoom: Math.max(18.4, mapa.getZoom()) });
  }

  const disponibilidad = mercadoActual && puestoActual &&
    disponibilidadPuesto(mercadoActual.tianguis, puestoActual.puesto, ahora);
  const mercadoAbierto = mercadoActual && tianguisAbierto(mercadoActual.tianguis, ahora);
  return <main className="vista-visitante">
    <style>{estilosMapaTianguis}</style>
    <aside className="visitante-panel">
      <h1>Marchantitos</h1>
      <div className="visitante-filtros">
        <label htmlFor="dia-visitante">Día</label>
        <select id="dia-visitante" value={dia} onChange={e => { setDia(e.target.value); seleccionar(null); filtrarCategoria(null); }}>
          <option value="">Todos los días</option>
          {DIAS.map(d => <option key={d}>{d}</option>)}
        </select>
        <button type="button" disabled={!listo || !visibles.length}
          onClick={() => { seleccionar(null); filtrarCategoria(null); if (mapaRef.current) centrar(mapaRef.current, visibles, 'general'); }}>
          Ver todos
        </button>
      </div>
      {error
        ? <section role="alert"><p>No se pudo cargar el mapa.</p>
          <button type="button" onClick={() => { setError(false); reintentar(n => n + 1); }}>Reintentar</button></section>
        : !mercados ? <p role="status">Cargando tianguis…</p>
        : !visibles.length ? <p role="status">{dia ? 'Sin tianguis para este día.' : 'Aún no hay tianguis publicados.'}</p>
        : <label className="visitante-selector">
          Tianguis
          <select aria-label="Tianguis" value={mercadoActual?.tianguis.id ?? ''} disabled={!listo}
            onChange={e => { if (e.target.value) acercar(e.target.value, 'mancha'); else seleccionar(null); }}>
            <option value="">Elige un tianguis</option>
            {visibles.map(({ tianguis: t }) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
          </select>
        </label>}
      {mercadoActual && <section className="visitante-ficha" aria-label="Ficha del tianguis">
        <div className="visitante-encabezado">
          <h2>{mercadoActual.tianguis.nombre}</h2>
          <span className={`mini-estado ${mercadoAbierto ? 'abierto' : 'cerrado'}`}>{mercadoAbierto ? 'Abierto' : 'Cerrado'}</span>
        </div>
        <p>{mercadoActual.tianguis.dias.join(', ')} · {horario(mercadoActual.tianguis)}</p>
        {mercadoActual.puestos.length
          ? <button type="button" onClick={() => acercar(mercadoActual.tianguis.id, 'puestos')}>Ver puestos</button>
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
        className="visitante-ficha visitante-catalogo">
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
    <div className="visitante-escena">
      <div className="map-container visitante-mapa" ref={contenedor} aria-label="Mapa de tianguis" />
      {puestoActual && disponibilidad && <section className="visitante-ficha visitante-ficha-puesto" aria-label="Ficha del puesto">
        <div className="visitante-encabezado">
          <h2>{puestoActual.puesto.nombreComercial?.trim() || 'Puesto comercial'}</h2>
          <button type="button" onClick={() => seleccionar({ mercado: mercadoActual.tianguis.id })}>Cerrar</button>
        </div>
        <p className="visitante-puesto-categoria">
          <span className="visitante-categoria-color" style={{ backgroundColor: puestoActual.figura.properties.color }} aria-hidden="true" />
          {puestoActual.categoria?.nombre ?? 'Sin categoría'}
        </p>
        <p className={`mini-estado ${disponibilidad.estado}`}>{disponibilidad.texto}</p>
        {puestoActual.puesto.descripcionComercial && <p>{puestoActual.puesto.descripcionComercial}</p>}
        {!!puestoActual.puesto.productos?.length && <p>{puestoActual.puesto.productos.join(', ')}</p>}
        {puestoActual.puesto.aceptaTarjeta && <p>Acepta pagos con tarjeta</p>}
      </section>}
    </div>
  </main>;
}
