BEGIN;

CREATE FUNCTION public.cargar_mapa_visitante()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH tianguis_visibles AS (
    SELECT t.*
    FROM public.tianguis t
    WHERE t.estado = 'publicado'
  ),
  puestos_visibles AS (
    SELECT p.id, p.cuadra_id, p.carril, p.desde, p.hasta, p.partes, p.vertices,
           CASE WHEN hereda.perfil THEN m.categoria_id ELSE p.categoria_id END AS categoria_id,
           CASE WHEN hereda.perfil THEN m.nombre ELSE p.nombre_comercial END AS nombre_comercial,
           CASE WHEN hereda.perfil THEN m.descripcion_comercial ELSE p.descripcion_comercial END AS descripcion_comercial,
           CASE WHEN hereda.perfil THEN m.productos ELSE p.productos END AS productos,
           CASE WHEN hereda.perfil THEN m.acepta_tarjeta ELSE p.acepta_tarjeta END AS acepta_tarjeta,
           CASE
             WHEN usa.horario = 'comerciante' AND hereda.horario THEN m.apertura_habitual
             WHEN usa.horario = 'particular' THEN p.apertura_particular
           END AS apertura_particular,
           CASE
             WHEN usa.horario = 'comerciante' AND hereda.horario THEN m.cierre_habitual
             WHEN usa.horario = 'particular' THEN p.cierre_particular
           END AS cierre_particular,
           CASE
             WHEN usa.horario = 'particular' OR (usa.horario = 'comerciante' AND hereda.horario)
               THEN 'particular'
             ELSE 'tianguis'
           END AS fuente_horario
    FROM public.puestos p
    JOIN public.cuadras c ON c.id = p.cuadra_id
    JOIN tianguis_visibles t ON t.id = c.tianguis_id
    LEFT JOIN public.comerciantes m ON m.id = p.comerciante_id
    CROSS JOIN LATERAL (
      SELECT (p.heredar_comerciante IS TRUE AND m.id IS NOT NULL) AS perfil,
             COALESCE(m.apertura_habitual < m.cierre_habitual, false) AS horario
    ) hereda
    CROSS JOIN LATERAL (
      SELECT COALESCE(p.fuente_horario::text, CASE
        WHEN p.apertura_particular IS NOT NULL OR p.cierre_particular IS NOT NULL THEN 'particular'
        WHEN hereda.horario THEN 'comerciante'
        ELSE 'tianguis'
      END) AS horario
    ) usa
    WHERE p.activo IS DISTINCT FROM false
  )
  SELECT jsonb_build_object(
    'tianguis', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', t.id, 'numero', t.numero, 'codigo', t.codigo, 'nombre', t.nombre,
        'estado', t.estado, 'dias', t.dias, 'apertura', t.apertura, 'cierre', t.cierre,
        'vertices', t.vertices, 'ancho_visual', t.ancho_visual
      ) ORDER BY t.numero)
      FROM tianguis_visibles t
    ), '[]'::jsonb),
    'ejes', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', e.id, 'tianguis_id', e.tianguis_id, 'codigo', e.codigo, 'vertices', '[]'::jsonb
      ) ORDER BY e.id)
      FROM public.ejes e JOIN tianguis_visibles t ON t.id = e.tianguis_id
    ), '[]'::jsonb),
    'cuadras', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', c.id, 'tianguis_id', c.tianguis_id, 'tramo', c.tramo, 'tipo_calle', c.tipo_calle,
        'recorte', c.recorte, 'ancho_perimetral', c.ancho_perimetral, 'ancho_central', c.ancho_central,
        'limites_centrales', c.limites_centrales, 'guias_manuales', c.guias_manuales,
        'modo_central', c.modo_central, 'carriles_desactivados', c.carriles_desactivados
      ) ORDER BY c.id)
      FROM public.cuadras c WHERE EXISTS (SELECT 1 FROM puestos_visibles p WHERE p.cuadra_id = c.id)
    ), '[]'::jsonb),
    'puestos', COALESCE((
      SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM puestos_visibles p
    ), '[]'::jsonb),
    'categorias', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', c.id, 'nombre', c.nombre, 'color', c.color) ORDER BY c.id)
      FROM public.categorias c WHERE EXISTS (SELECT 1 FROM puestos_visibles p WHERE p.categoria_id = c.id)
    ), '[]'::jsonb)
  );
$$;

REVOKE ALL ON FUNCTION public.cargar_mapa_visitante() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cargar_mapa_visitante() TO anon, authenticated;

COMMIT;
