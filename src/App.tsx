
import { useEffect, useRef, useState } from 'react';
import {
  Map,
  NavigationControl,
  setWorkerUrl
} from 'maplibre-gl';

import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import './App.css';

setWorkerUrl(workerUrl);

function App() {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Map | null>(null);

  const [pitch, setPitch] = useState(50);
  const [bearing, setBearing] = useState(-20);
  const [ancho, setAncho] = useState(1);
  const [mapReady, setMapReady] = useState(false);
  const [capaDisponible, setCapaDisponible] = useState(false);

  // Crear el mapa una sola vez
  useEffect(() => {
    if (!container.current) return;

    const map = new Map({
      container: container.current,
      style: 'https://tiles.openfreemap.org/styles/liberty',

      // Zona aproximada de Monte Carmelo
      center: [-103.3333, 20.7047],

      zoom: 17,
      pitch: 50,
      bearing: -20,
      maxPitch: 60
    });

    mapRef.current = map;

    map.addControl(
        new NavigationControl(),
        'top-right'
    );

    map.on('load', () => {
      setCapaDisponible(Boolean(map.getLayer('road_minor')));
      setMapReady(true);
    });

    map.on('error', (event) => {
      console.error('MapLibre:', event.error);
    });

    return () => {
      mapRef.current = null;
      map.remove();
    };
  }, []);

  // Cambiar inclinación
  useEffect(() => {
    if (mapReady) {
      mapRef.current?.setPitch(pitch);
    }
  }, [pitch, mapReady]);

  // Cambiar rotación
  useEffect(() => {
    if (mapReady) {
      mapRef.current?.setBearing(bearing);
    }
  }, [bearing, mapReady]);

  // Prueba de anchura visual de calles secundarias
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;

    // Ajustamos las capas de las calles menores.
    // La anchura se expresa en píxeles.
    if (map.getLayer('road_minor')) {
      map.setPaintProperty('road_minor', 'line-width', [
        'interpolate',
        ['linear'],
        ['zoom'],
        14, 2.5 * ancho,
        16, 6 * ancho,
        18, 14 * ancho,
        20, 20 * ancho
      ]);
    }

    if (map.getLayer('road_minor_casing')) {
      map.setPaintProperty('road_minor_casing', 'line-width', [
        'interpolate',
        ['linear'],
        ['zoom'],
        14, 4 * ancho,
        16, 8 * ancho,
        18, 16 * ancho,
        20, 22 * ancho
      ]);
    }
  }, [ancho, mapReady]);

  return (
      <div className="app" style={{ position: 'relative' }}>
        <div ref={container} className="map-container" />

        <div style={{
          position: 'absolute',
          top: 20,
          left: 20,
          zIndex: 10,
          width: 280,
          padding: 20,
          background: 'white',
          borderRadius: 12,
          boxShadow: '0 3px 15px #0003',
          fontFamily: 'Arial, sans-serif',
          color: '#222'
        }}>
          <h3 style={{ marginTop: 0 }}>Marchantitos</h3>

          <p style={{ fontSize: 13 }}>
            Laboratorio de mapas — Monte Carmelo
          </p>

          <label>Pitch: {pitch}°</label>
          <input
              type="range"
              min="0"
              max="60"
              value={pitch}
              onChange={e => setPitch(Number(e.target.value))}
              style={{ width: '100%' }}
          />

          <label>Bearing: {bearing}°</label>
          <input
              type="range"
              min="-180"
              max="180"
              value={bearing}
              onChange={e => setBearing(Number(e.target.value))}
              style={{ width: '100%' }}
          />

          <label>Ancho visual: {ancho}x</label>
          <input
              type="range"
              min="1"
              max="3"
              step="0.5"
              value={ancho}
              onChange={e => setAncho(Number(e.target.value))}
              style={{ width: '100%' }}
              disabled={!capaDisponible}
          />

          <p style={{ fontSize: 12, color: '#666' }}>
            {capaDisponible
                ? 'Prueba activa sobre calles secundarias.'
                : 'Esperando capa vectorial de calles...'}
          </p>
        </div>
      </div>
  );
}

export default App;
