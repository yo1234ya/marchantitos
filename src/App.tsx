
import { useEffect, useRef } from 'react';
import {
  Map,
  NavigationControl,
  setWorkerUrl
} from 'maplibre-gl';

import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

import 'maplibre-gl/dist/maplibre-gl.css';
import './App.css';

// Configurar el Worker de MapLibre para Vite
setWorkerUrl(workerUrl);

function App() {
  const mapContainer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!mapContainer.current) return;

    // Crear el mapa
    const map = new Map({
      container: mapContainer.current,

      // Mapa base OpenFreeMap
      style: 'https://tiles.openfreemap.org/styles/liberty',

      // Guadalajara, Jalisco
      center: [-103.35, 20.70],

      // Configuración inicial de cámara
      zoom: 15,
      pitch: 50,
      bearing: -20
    });

    // Controles de navegación
    map.addControl(
        new NavigationControl(),
        'top-right'
    );

    // Mostrar errores en la consola
    map.on('error', (event) => {
      console.error('Error de MapLibre:', event.error);
    });

    // Limpiar el mapa al desmontar el componente
    return () => {
      map.remove();
    };

  }, []);

  return (
      <div className="app">
        <div
            ref={mapContainer}
            className="map-container"
        />
      </div>
  );
}

export default App;
