import { MercatorCoordinate, type CustomLayerInterface, type Map as MapLibreMap } from 'maplibre-gl';
import type { Coordenada } from './mapaTianguis';

type PuntoCarpa = [number, number, number];

export type TechoVisitante = {
  categoriaId: string;
  color: string;
  caras: Array<{ vertices: [PuntoCarpa, PuntoCarpa, PuntoCarpa]; luz: number }>;
};

function interpolar(a: Coordenada, b: Coordenada, fraccion: number): Coordenada {
  return [a[0] + (b[0] - a[0]) * fraccion, a[1] + (b[1] - a[1]) * fraccion];
}

export function techoToldo(esquinas: [Coordenada, Coordenada, Coordenada, Coordenada],
    alero: number, escalaAltura: number, color: string, categoriaId: string): TechoVisitante {
  const [a, b, c, d] = esquinas;
  const dx = (b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180);
  const largo = Math.hypot(dx, b[1] - a[1]);
  const ancho = Math.hypot((d[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), d[1] - a[1]);
  const remate = Math.min(0.5, ancho / (2 * Math.max(largo, 1e-9)));
  const centroA = interpolar(a, d, 0.5);
  const centroB = interpolar(b, c, 0.5);
  const punto = (p: Coordenada, altura: number): PuntoCarpa => [p[0], p[1], altura * escalaAltura];
  const cima = alero + Math.min(0.58, ancho * 111195 * 0.25);
  const [va, vb, vc, vd] = esquinas.map(esquina => punto(esquina, alero));
  const r1 = punto(interpolar(centroA, centroB, remate), cima);
  const r2 = punto(interpolar(centroB, centroA, remate), cima);
  const caras: TechoVisitante['caras'] = [
    { vertices: [va, vb, r1], luz: 1.03 },
    { vertices: [vb, r2, r1], luz: 1.03 },
    { vertices: [vb, vc, r2], luz: 0.88 },
    { vertices: [vc, vd, r2], luz: 0.80 },
    { vertices: [vd, r1, r2], luz: 0.80 },
    { vertices: [vd, va, r1], luz: 0.94 }
  ];
  return { categoriaId, color, caras };
}

type ContextoGL = WebGLRenderingContext | WebGL2RenderingContext;
const VERTICE = `
  uniform mat4 u_matriz;
  attribute vec3 a_posicion;
  attribute vec3 a_color;
  varying lowp vec3 v_color;
  void main() {
    gl_Position = u_matriz * vec4(a_posicion, 1.0);
    v_color = a_color;
  }`;
const FRAGMENTO = `
  varying lowp vec3 v_color;
  void main() { gl_FragColor = vec4(v_color, 1.0); }`;

function programaTechos(gl: ContextoGL) {
  const programa = gl.createProgram();
  if (!programa) return null;
  for (const [tipo, fuente] of [[gl.VERTEX_SHADER, VERTICE], [gl.FRAGMENT_SHADER, FRAGMENTO]] as const) {
    const shader = gl.createShader(tipo);
    if (!shader) { gl.deleteProgram(programa); return null; }
    gl.shaderSource(shader, fuente);
    gl.compileShader(shader);
    gl.attachShader(programa, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(programa);
  if (gl.getProgramParameter(programa, gl.LINK_STATUS)) return programa;
  gl.deleteProgram(programa);
  return null;
}

function colorRgb(color: string): [number, number, number] {
  const hex = /^#[0-9a-f]{6}$/i.test(color) ? color.slice(1) : 'B4BCC5';
  const valor = parseInt(hex, 16);
  return [(valor >> 16) / 255, ((valor >> 8) & 255) / 255, (valor & 255) / 255];
}

export function crearCapaTechos(mapa: MapLibreMap, zoomMinimo: number) {
  let programa: WebGLProgram | null = null;
  let buffer: WebGLBuffer | null = null;
  let posicion = -1;
  let color = -1;
  let matrizUniforme: WebGLUniformLocation | null = null;
  let origen: MercatorCoordinate | undefined;
  let datos = new Float32Array();
  let actualizados = false;
  const matriz = new Float32Array(16);

  function actualizar(techos: TechoVisitante[], categoria: string | null) {
    const primerPunto = techos[0]?.caras[0]?.vertices[0];
    origen = primerPunto && MercatorCoordinate.fromLngLat([primerPunto[0], primerPunto[1]]);
    const vertices: number[] = [];
    if (origen) {
      for (const techo of techos) {
        const rgb = colorRgb(categoria === null || techo.categoriaId === categoria ? techo.color : '#B9BEB8');
        for (const cara of techo.caras) {
          const tono = rgb.map(canal => Math.min(1, canal * cara.luz));
          for (const [lng, lat, altura] of cara.vertices) {
            const punto = MercatorCoordinate.fromLngLat([lng, lat], altura);
            vertices.push(punto.x - origen.x, punto.y - origen.y, punto.z, ...tono);
          }
        }
      }
    }
    datos = new Float32Array(vertices);
    actualizados = false;
    mapa.triggerRepaint();
  }

  const capa: CustomLayerInterface = {
    id: 'visitante-techos-inclinados',
    type: 'custom',
    renderingMode: '3d',
    onAdd(_mapa, gl) {
      programa = programaTechos(gl);
      buffer = gl.createBuffer();
      if (!programa) return;
      posicion = gl.getAttribLocation(programa, 'a_posicion');
      color = gl.getAttribLocation(programa, 'a_color');
      matrizUniforme = gl.getUniformLocation(programa, 'u_matriz');
      actualizados = false;
    },
    onRemove(_mapa, gl) {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(programa);
    },
    render(gl, { defaultProjectionData }) {
      if (!programa || !buffer || !origen || !datos.length || mapa.getZoom() < zoomMinimo) return;
      const proyeccion = defaultProjectionData.mainMatrix;
      matriz.set(proyeccion);
      // Trasladar en la CPU conserva la precisión de las coordenadas pequeñas de cada puesto.
      for (let i = 0; i < 4; i++) {
        matriz[12 + i] = proyeccion[12 + i] + proyeccion[i] * origen.x + proyeccion[4 + i] * origen.y;
      }
      gl.useProgram(programa);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      if (!actualizados) {
        gl.bufferData(gl.ARRAY_BUFFER, datos, gl.STATIC_DRAW);
        actualizados = true;
      }
      gl.uniformMatrix4fv(matrizUniforme, false, matriz);
      gl.enableVertexAttribArray(posicion);
      gl.enableVertexAttribArray(color);
      gl.vertexAttribPointer(posicion, 3, gl.FLOAT, false, 24, 0);
      gl.vertexAttribPointer(color, 3, gl.FLOAT, false, 24, 12);
      gl.drawArrays(gl.TRIANGLES, 0, datos.length / 6);
      gl.disableVertexAttribArray(posicion);
      gl.disableVertexAttribArray(color);
    }
  };
  return { capa, actualizar };
}
