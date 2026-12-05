import EditorAdmin from './Editor';
import VistaVisitante from './VistaVisitante';

export type {
  CategoriaComercial, Comerciante, Cuadra, DistribucionTianguis,
  EjeComercial, Proyecto, Puesto, RegistroComerciantes, Tianguis
} from './Editor';

export default function App() {
  const ruta = window.location.pathname.replace(/\/+$/, '') || '/';
  if (ruta === '/admin') return <EditorAdmin />;
  if (ruta === '/') return <VistaVisitante />;
  return <main className="acceso-admin"><section className="acceso-tarjeta">
    <h1>Página no encontrada</h1>
    <a href="/">Volver al mapa</a>
  </section></main>;
}
