BEGIN;

CREATE OR REPLACE FUNCTION public.cargar_comerciantes_visitante()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH comerciantes_visibles AS (
    SELECT t.id AS tianguis_id, m.nombre,
           jsonb_agg(p.id ORDER BY p.id) AS puesto_ids
    FROM public.tianguis t
    JOIN public.cuadras c ON c.tianguis_id = t.id
    JOIN public.puestos p ON p.cuadra_id = c.id
    JOIN public.comerciantes m ON m.id = p.comerciante_id
    WHERE t.estado = 'publicado' AND p.activo IS DISTINCT FROM false
      AND NULLIF(btrim(m.nombre), '') IS NOT NULL
    GROUP BY t.id, m.id, m.nombre
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.tianguis_id, c.nombre, c.puesto_ids), '[]'::jsonb)
  FROM comerciantes_visibles c;
$$;

REVOKE ALL ON FUNCTION public.cargar_comerciantes_visitante() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cargar_comerciantes_visitante() TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
