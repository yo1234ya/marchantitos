import type { FillLayerSpecification, LineLayerSpecification, Map as MapLibreMap } from 'maplibre-gl';
import { crucesPeatonales, ubicacionesCruces } from './crucesPeatonales';
import { ZOOM_PUESTOS } from './mapaTianguis';
import { zonasVerdesVisitante } from './zonasVerdesVisitante';

const ATRIBUCION_OSM = '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>';

const coloresSuelo: Partial<Record<string, string>> = {
  landcover_wood: '#B5D7C7',
  landcover_grass: '#D3E8DA',
  landuse_pitch: '#D2E5D6',
  landuse_track: '#D2E5D6',
  landuse_cemetery: '#DEE9DC',
  landuse_school: '#EEEAF0',
  landuse_hospital: '#F1E8EF',
  water: '#BBDCE7'
};

function colorVialidad(id: string) {
  if (!/^(road|bridge|tunnel)_/.test(id) || /rail/.test(id)) return;
  if (id.endsWith('_casing')) return /motorway|trunk|primary/.test(id) ? '#CFC2AD' : '#D4CDD4';
  if (id.includes('path_pedestrian')) return '#FCFAFB';
  if (/motorway|trunk|primary/.test(id)) return '#F1E2C2';
  if (id.includes('secondary_tertiary')) return '#F4EBD9';
  if (/minor|street|service_track|_link/.test(id)) return '#FDFCFC';
}

function agregarCopasIlustradas(mapa: MapLibreMap) {
  const idsVerdes = ['park', 'landcover_wood', 'landcover_grass'];
  const capas = mapa.getStyle().layers.filter((capa): capa is FillLayerSpecification =>
    capa.type === 'fill' && idsVerdes.includes(capa.id));

  const lienzo = document.createElement('canvas');
  lienzo.width = lienzo.height = 256;
  const pluma = lienzo.getContext('2d');
  if (!pluma) return;
  pluma.scale(2, 2);

  const copas = [
    [18, 21, 5], [29, 27, 6], [15, 35, 4],
    [89, 16, 5], [107, 40, 6], [98, 53, 4],
    [56, 72, 6], [68, 79, 5], [48, 86, 4], [21, 108, 5],
    [106, 103, 6], [113, 114, 4]
  ];
  for (const [x, y, escala] of copas) {
    const radio = escala * 1.25;
    pluma.fillStyle = '#345B4D40';
    pluma.beginPath();
    pluma.ellipse(x + 2, y + 3, radio, radio * 0.8, 0, 0, 2 * Math.PI);
    pluma.fill();
    pluma.fillStyle = '#4C7E69';
    pluma.beginPath();
    pluma.arc(x, y, radio, 0, 2 * Math.PI);
    pluma.fill();
    pluma.fillStyle = '#80AD95';
    pluma.beginPath();
    pluma.arc(x - radio * 0.26, y - radio * 0.3, radio * 0.62, 0, 2 * Math.PI);
    pluma.fill();
  }

  const patron = 'visitante-copas-ilustradas';
  mapa.addImage(patron, pluma.getImageData(0, 0, 256, 256), { pixelRatio: 2 });
  const antesDe = ['water', 'road_minor', 'building'].find(id => mapa.getLayer(id));
  for (const capa of capas) {
    mapa.addLayer({
      ...capa,
      id: `${capa.id}-copas-ilustradas`,
      minzoom: Math.max(15, capa.minzoom ?? 0),
      paint: {
        'fill-pattern': patron,
        'fill-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0, 16.5, 0.66, 19, 0.85]
      }
    }, antesDe);
  }

  const zonasVerdes = 'visitante-zonas-verdes';
  const icono = 'visitante-grupo-de-copas';
  mapa.addSource(zonasVerdes, { type: 'geojson', data: zonasVerdesVisitante, attribution: ATRIBUCION_OSM });
  mapa.addImage(icono, pluma.getImageData(14, 22, 68, 68), { pixelRatio: 2 });
  mapa.addLayer({
    id: 'visitante-arboles-de-parque', source: zonasVerdes, type: 'symbol', minzoom: 15.5,
    layout: {
      'icon-image': icono, 'icon-size': ['interpolate', ['linear'], ['zoom'], 15.5, 0.72, 18, 1, 20, 1.22],
      'icon-padding': 3
    },
    paint: { 'icon-opacity': 0.92 }
  });
}

function agregarIndicadoresDeCruce(mapa: MapLibreMap) {
  const lienzo = document.createElement('canvas');
  lienzo.width = lienzo.height = 40;
  const pluma = lienzo.getContext('2d');
  if (!pluma) return;
  pluma.beginPath();
  pluma.arc(20, 20, 17, 0, Math.PI * 2);
  pluma.fillStyle = '#FAFDFB';
  pluma.strokeStyle = '#4A6766';
  pluma.lineWidth = 2.5;
  pluma.fill();
  pluma.stroke();
  pluma.beginPath();
  pluma.arc(22, 11, 2.8, 0, Math.PI * 2);
  pluma.fillStyle = '#284C4B';
  pluma.fill();
  pluma.beginPath();
  pluma.moveTo(12, 21); pluma.lineTo(17, 17); pluma.lineTo(22, 16); pluma.lineTo(25, 21); pluma.lineTo(29, 21);
  pluma.moveTo(22, 16); pluma.lineTo(19, 23); pluma.lineTo(25, 29);
  pluma.moveTo(19, 23); pluma.lineTo(15, 29); pluma.lineTo(11, 31);
  pluma.strokeStyle = '#284C4B';
  pluma.lineWidth = 2.6;
  pluma.lineCap = 'round';
  pluma.lineJoin = 'round';
  pluma.stroke();

  const referencia = 'visitante-cruce-ubicacion';
  mapa.addImage(referencia, pluma.getImageData(0, 0, 40, 40), { pixelRatio: 2 });
  mapa.addSource(referencia, { type: 'geojson', data: ubicacionesCruces, attribution: ATRIBUCION_OSM });
  mapa.addLayer({
    id: referencia, source: referencia, type: 'symbol', minzoom: ZOOM_PUESTOS - 0.5,
    layout: {
      'icon-image': referencia,
      'icon-size': ['interpolate', ['linear'], ['zoom'], ZOOM_PUESTOS - 0.5, 0.75, 19, 1],
      'icon-padding': 2
    }
  });
}

function agregarCrucesPeatonales(mapa: MapLibreMap) {
  const fuente = 'visitante-cruces-peatonales';
  mapa.addSource(fuente, {
    type: 'geojson', data: crucesPeatonales,
    attribution: ATRIBUCION_OSM
  });
  const antesDe = ['building', 'waterway_line_label'].find(id => mapa.getLayer(id));
  const ancho: NonNullable<LineLayerSpecification['paint']>['line-width'] =
    ['interpolate', ['exponential', 2], ['zoom'], ZOOM_PUESTOS, 2.7, 20, 19, 22, 45];
  mapa.addLayer({
    id: 'visitante-cruces-cebra', type: 'line', source: fuente, minzoom: ZOOM_PUESTOS,
    filter: ['==', ['get', 'tipo'], 'cebra'],
    paint: {
      'line-color': '#FFFFFF', 'line-width': ancho, 'line-opacity': 1, 'line-dasharray': [0.25, 0.24]
    }
  }, antesDe);

  for (const lado of [-1, 1]) {
    mapa.addLayer({
      id: lado < 0 ? 'visitante-cruces-borde-a' : 'visitante-cruces-borde-b',
      type: 'line', source: fuente, minzoom: ZOOM_PUESTOS,
      filter: ['==', ['get', 'tipo'], 'marcado'],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': '#FFFFFF', 'line-opacity': 0.98,
        'line-width': ['interpolate', ['exponential', 2], ['zoom'], ZOOM_PUESTOS, 0.9, 20, 3.3, 22, 7],
        'line-offset': ['interpolate', ['exponential', 2], ['zoom'], ZOOM_PUESTOS, lado, 20, lado * 6, 22, lado * 14]
      }
    }, antesDe);
  }
}

export function aplicarEstiloMapaVisitante(mapa: MapLibreMap) {
  for (const { id, type } of mapa.getStyle().layers) {
    if (type === 'background' && id === 'background') {
      mapa.setPaintProperty(id, 'background-color', '#F3F0F2');
    } else if (type === 'fill') {
      if (id === 'park') {
        mapa.setPaintProperty(id, 'fill-color', '#CEE5D9');
        mapa.setPaintProperty(id, 'fill-opacity', 0.92);
        mapa.setPaintProperty(id, 'fill-outline-color', '#ADCFC1');
      } else if (id === 'building') {
        mapa.setPaintProperty(id, 'fill-color', '#E0D9DE');
        mapa.setPaintProperty(id, 'fill-outline-color', '#CFC4CE');
      } else {
        const color = coloresSuelo[id];
        if (color) mapa.setPaintProperty(id, 'fill-color', color);
      }
    } else if (type === 'fill-extrusion' && id === 'building-3d') {
      mapa.setPaintProperty(id, 'fill-extrusion-color', '#E9E1E6');
      mapa.setPaintProperty(id, 'fill-extrusion-opacity', 0.92);
    } else if (type === 'line') {
      const color = id === 'park_outline' ? '#ADCFC1' : colorVialidad(id);
      if (id === 'road_path_pedestrian') {
        mapa.setPaintProperty(id, 'line-color', ['interpolate', ['linear'], ['zoom'], 14, '#FCFAFB',
          ZOOM_PUESTOS, '#DED3DB', 20, '#CFC2CB']);
      } else if (color) mapa.setPaintProperty(id, 'line-color', color);
    } else if (type === 'symbol' && id.startsWith('highway-name-')) {
      mapa.setPaintProperty(id, 'text-color', id === 'highway-name-path' ? '#465D58' : '#534C56');
      mapa.setPaintProperty(id, 'text-halo-color', '#FCFAFC');
    }
  }
  if (mapa.getLayer('poi_r20')?.type === 'symbol') mapa.setLayerZoomRange('poi_r20', 18.5, 24);
  agregarCopasIlustradas(mapa);
  agregarCrucesPeatonales(mapa);
  agregarIndicadoresDeCruce(mapa);
}
