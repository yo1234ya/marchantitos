BEGIN;

ALTER TABLE public.tianguis
  ADD COLUMN IF NOT EXISTS colonia text,
  ADD COLUMN IF NOT EXISTS municipio text;

-- Un cliente anterior omite estos campos. Un texto vacío permite borrarlos explícitamente.
CREATE OR REPLACE FUNCTION public.guardar_editor(p_revision bigint, p_datos jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE estado privado.estado_editor%ROWTYPE;
        tabla text;
        ultimo_t bigint;
        ultimo_c bigint;
BEGIN
    IF NOT privado.es_administrador() THEN
        RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO STRICT estado FROM privado.estado_editor WHERE id FOR UPDATE;
    IF p_revision IS DISTINCT FROM estado.revision THEN
        RAISE EXCEPTION 'Otra sesión modificó el editor. Recarga antes de guardar.' USING ERRCODE = '40001';
    END IF;
    IF jsonb_typeof(p_datos) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Formato de datos inválido';
    END IF;
    FOREACH tabla IN ARRAY ARRAY['categorias','comerciantes','tianguis','ejes','cuadras','puestos'] LOOP
        IF jsonb_typeof(p_datos->tabla) IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'Falta la colección %', tabla;
        END IF;
    END LOOP;
    ultimo_t := (p_datos->>'ultimo_tianguis')::bigint;
    ultimo_c := (p_datos->>'ultimo_comerciante')::bigint;
    IF ultimo_t IS NULL OR ultimo_c IS NULL OR ultimo_t < estado.ultimo_tianguis OR ultimo_c < estado.ultimo_comerciante THEN
        RAISE EXCEPTION 'Contadores inválidos';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_populate_recordset(NULL::public.tianguis,p_datos->'tianguis') x WHERE x.numero > ultimo_t)
       OR EXISTS (SELECT 1 FROM jsonb_populate_recordset(NULL::public.comerciantes,p_datos->'comerciantes') x WHERE x.numero > ultimo_c) THEN
        RAISE EXCEPTION 'Código fuera del contador';
    END IF;
    IF EXISTS (SELECT 1 FROM public.tianguis t JOIN jsonb_populate_recordset(NULL::public.tianguis,p_datos->'tianguis') x USING(id) WHERE t.numero IS DISTINCT FROM x.numero)
       OR EXISTS (SELECT 1 FROM public.comerciantes t JOIN jsonb_populate_recordset(NULL::public.comerciantes,p_datos->'comerciantes') x USING(id) WHERE t.numero IS DISTINCT FROM x.numero) THEN
        RAISE EXCEPTION 'No se puede cambiar un código permanente';
    END IF;
    -- El eje puede reemplazarse por otro con el mismo código; la FK compuesta
    -- de cuadras se verifica al terminar la transacción.
    DELETE FROM public.ejes t WHERE NOT EXISTS (
        SELECT 1 FROM jsonb_populate_recordset(NULL::public.ejes,p_datos->'ejes') x WHERE x.id=t.id
    );

    INSERT INTO public.categorias AS t (id, nombre, color)
        SELECT x.id, x.nombre, x.color
        FROM jsonb_populate_recordset(NULL::public.categorias, p_datos->'categorias') x
    WHERE true
    ON CONFLICT (id) DO UPDATE SET
        nombre=EXCLUDED.nombre,
        color=EXCLUDED.color
    WHERE (t.nombre, t.color) IS DISTINCT FROM (EXCLUDED.nombre, EXCLUDED.color);

    INSERT INTO public.comerciantes AS t (id, numero, nombre, categoria_id, descripcion_comercial, contacto_comercial, acepta_tarjeta, responsables, productos, observaciones, apertura_habitual, cierre_habitual)
        SELECT x.id, x.numero, x.nombre, x.categoria_id, x.descripcion_comercial, x.contacto_comercial, x.acepta_tarjeta, x.responsables, x.productos, x.observaciones, x.apertura_habitual, x.cierre_habitual
        FROM jsonb_populate_recordset(NULL::public.comerciantes, p_datos->'comerciantes') x
    WHERE true
    ON CONFLICT (id) DO UPDATE SET
        nombre=EXCLUDED.nombre,
        categoria_id=EXCLUDED.categoria_id,
        descripcion_comercial=EXCLUDED.descripcion_comercial,
        contacto_comercial=EXCLUDED.contacto_comercial,
        acepta_tarjeta=EXCLUDED.acepta_tarjeta,
        responsables=EXCLUDED.responsables,
        productos=EXCLUDED.productos,
        observaciones=EXCLUDED.observaciones,
        apertura_habitual=EXCLUDED.apertura_habitual,
        cierre_habitual=EXCLUDED.cierre_habitual
    WHERE (t.nombre, t.categoria_id, t.descripcion_comercial, t.contacto_comercial, t.acepta_tarjeta, t.responsables, t.productos, t.observaciones, t.apertura_habitual, t.cierre_habitual) IS DISTINCT FROM (EXCLUDED.nombre, EXCLUDED.categoria_id, EXCLUDED.descripcion_comercial, EXCLUDED.contacto_comercial, EXCLUDED.acepta_tarjeta, EXCLUDED.responsables, EXCLUDED.productos, EXCLUDED.observaciones, EXCLUDED.apertura_habitual, EXCLUDED.cierre_habitual);

    INSERT INTO public.tianguis AS t (id, numero, nombre, descripcion, colonia, municipio, estado, dias, apertura, cierre, vertices, ancho_visual)
        SELECT x.id, x.numero, x.nombre, x.descripcion, x.colonia, x.municipio, x.estado, x.dias, x.apertura, x.cierre, x.vertices, x.ancho_visual
        FROM jsonb_populate_recordset(NULL::public.tianguis, p_datos->'tianguis') x
    WHERE true
    ON CONFLICT (id) DO UPDATE SET
        nombre=EXCLUDED.nombre,
        descripcion=EXCLUDED.descripcion,
        colonia=COALESCE(EXCLUDED.colonia, t.colonia),
        municipio=COALESCE(EXCLUDED.municipio, t.municipio),
        estado=EXCLUDED.estado,
        dias=EXCLUDED.dias,
        apertura=EXCLUDED.apertura,
        cierre=EXCLUDED.cierre,
        vertices=EXCLUDED.vertices,
        ancho_visual=EXCLUDED.ancho_visual
    WHERE (t.nombre, t.descripcion, t.colonia, t.municipio, t.estado, t.dias, t.apertura, t.cierre, t.vertices, t.ancho_visual) IS DISTINCT FROM (EXCLUDED.nombre, EXCLUDED.descripcion, COALESCE(EXCLUDED.colonia, t.colonia), COALESCE(EXCLUDED.municipio, t.municipio), EXCLUDED.estado, EXCLUDED.dias, EXCLUDED.apertura, EXCLUDED.cierre, EXCLUDED.vertices, EXCLUDED.ancho_visual);

    INSERT INTO public.ejes AS t (id, tianguis_id, codigo, nombre, vertices)
        SELECT x.id, x.tianguis_id, x.codigo, x.nombre, x.vertices
        FROM jsonb_populate_recordset(NULL::public.ejes, p_datos->'ejes') x
    WHERE true
    ON CONFLICT (id) DO UPDATE SET
        tianguis_id=EXCLUDED.tianguis_id,
        codigo=EXCLUDED.codigo,
        nombre=EXCLUDED.nombre,
        vertices=EXCLUDED.vertices
    WHERE (t.tianguis_id, t.codigo, t.nombre, t.vertices) IS DISTINCT FROM (EXCLUDED.tianguis_id, EXCLUDED.codigo, EXCLUDED.nombre, EXCLUDED.vertices);

    INSERT INTO public.cuadras AS t (id, tianguis_id, eje_id, calle, entre_inicio, entre_fin, tramo, tipo_calle, recorte, ancho_perimetral, ancho_central, limites_centrales, guias_manuales, modo_central, carriles_desactivados)
        SELECT x.id, x.tianguis_id, x.eje_id, x.calle, x.entre_inicio, x.entre_fin, x.tramo, x.tipo_calle, x.recorte, x.ancho_perimetral, x.ancho_central, x.limites_centrales, x.guias_manuales, x.modo_central, x.carriles_desactivados
        FROM jsonb_populate_recordset(NULL::public.cuadras, p_datos->'cuadras') x
    WHERE true
    ON CONFLICT (id) DO UPDATE SET
        tianguis_id=EXCLUDED.tianguis_id,
        eje_id=EXCLUDED.eje_id,
        calle=EXCLUDED.calle,
        entre_inicio=EXCLUDED.entre_inicio,
        entre_fin=EXCLUDED.entre_fin,
        tramo=EXCLUDED.tramo,
        tipo_calle=EXCLUDED.tipo_calle,
        recorte=EXCLUDED.recorte,
        ancho_perimetral=EXCLUDED.ancho_perimetral,
        ancho_central=EXCLUDED.ancho_central,
        limites_centrales=EXCLUDED.limites_centrales,
        guias_manuales=EXCLUDED.guias_manuales,
        modo_central=EXCLUDED.modo_central,
        carriles_desactivados=EXCLUDED.carriles_desactivados
    WHERE (t.tianguis_id, t.eje_id, t.calle, t.entre_inicio, t.entre_fin, t.tramo, t.tipo_calle, t.recorte, t.ancho_perimetral, t.ancho_central, t.limites_centrales, t.guias_manuales, t.modo_central, t.carriles_desactivados) IS DISTINCT FROM (EXCLUDED.tianguis_id, EXCLUDED.eje_id, EXCLUDED.calle, EXCLUDED.entre_inicio, EXCLUDED.entre_fin, EXCLUDED.tramo, EXCLUDED.tipo_calle, EXCLUDED.recorte, EXCLUDED.ancho_perimetral, EXCLUDED.ancho_central, EXCLUDED.limites_centrales, EXCLUDED.guias_manuales, EXCLUDED.modo_central, EXCLUDED.carriles_desactivados);

    INSERT INTO public.puestos AS t (id, cuadra_id, carril, desde, hasta, partes, vertices, categoria_id, comerciante_id, heredar_comerciante, nombre_comercial, descripcion_comercial, contacto_comercial, acepta_tarjeta, responsables, productos, fuente_horario, apertura_particular, cierre_particular, activo)
        SELECT x.id, x.cuadra_id, x.carril, x.desde, x.hasta, x.partes, x.vertices, x.categoria_id, x.comerciante_id, x.heredar_comerciante, x.nombre_comercial, x.descripcion_comercial, x.contacto_comercial, x.acepta_tarjeta, x.responsables, x.productos, x.fuente_horario, x.apertura_particular, x.cierre_particular, x.activo
        FROM jsonb_populate_recordset(NULL::public.puestos, p_datos->'puestos') x
    WHERE true
    ON CONFLICT (id) DO UPDATE SET
        cuadra_id=EXCLUDED.cuadra_id,
        carril=EXCLUDED.carril,
        desde=EXCLUDED.desde,
        hasta=EXCLUDED.hasta,
        partes=EXCLUDED.partes,
        vertices=EXCLUDED.vertices,
        categoria_id=EXCLUDED.categoria_id,
        comerciante_id=EXCLUDED.comerciante_id,
        heredar_comerciante=EXCLUDED.heredar_comerciante,
        nombre_comercial=EXCLUDED.nombre_comercial,
        descripcion_comercial=EXCLUDED.descripcion_comercial,
        contacto_comercial=EXCLUDED.contacto_comercial,
        acepta_tarjeta=EXCLUDED.acepta_tarjeta,
        responsables=EXCLUDED.responsables,
        productos=EXCLUDED.productos,
        fuente_horario=EXCLUDED.fuente_horario,
        apertura_particular=EXCLUDED.apertura_particular,
        cierre_particular=EXCLUDED.cierre_particular,
        activo=EXCLUDED.activo
    WHERE (t.cuadra_id, t.carril, t.desde, t.hasta, t.partes, t.vertices, t.categoria_id, t.comerciante_id, t.heredar_comerciante, t.nombre_comercial, t.descripcion_comercial, t.contacto_comercial, t.acepta_tarjeta, t.responsables, t.productos, t.fuente_horario, t.apertura_particular, t.cierre_particular, t.activo) IS DISTINCT FROM (EXCLUDED.cuadra_id, EXCLUDED.carril, EXCLUDED.desde, EXCLUDED.hasta, EXCLUDED.partes, EXCLUDED.vertices, EXCLUDED.categoria_id, EXCLUDED.comerciante_id, EXCLUDED.heredar_comerciante, EXCLUDED.nombre_comercial, EXCLUDED.descripcion_comercial, EXCLUDED.contacto_comercial, EXCLUDED.acepta_tarjeta, EXCLUDED.responsables, EXCLUDED.productos, EXCLUDED.fuente_horario, EXCLUDED.apertura_particular, EXCLUDED.cierre_particular, EXCLUDED.activo);

    DELETE FROM public.puestos t WHERE NOT EXISTS (
        SELECT 1 FROM jsonb_populate_recordset(NULL::public.puestos,p_datos->'puestos') x WHERE x.id=t.id
    );

    DELETE FROM public.cuadras t WHERE NOT EXISTS (
        SELECT 1 FROM jsonb_populate_recordset(NULL::public.cuadras,p_datos->'cuadras') x WHERE x.id=t.id
    );

    DELETE FROM public.ejes t WHERE NOT EXISTS (
        SELECT 1 FROM jsonb_populate_recordset(NULL::public.ejes,p_datos->'ejes') x WHERE x.id=t.id
    );

    DELETE FROM public.tianguis t WHERE NOT EXISTS (
        SELECT 1 FROM jsonb_populate_recordset(NULL::public.tianguis,p_datos->'tianguis') x WHERE x.id=t.id
    );

    DELETE FROM public.comerciantes t WHERE NOT EXISTS (
        SELECT 1 FROM jsonb_populate_recordset(NULL::public.comerciantes,p_datos->'comerciantes') x WHERE x.id=t.id
    );

    DELETE FROM public.categorias t WHERE NOT EXISTS (
        SELECT 1 FROM jsonb_populate_recordset(NULL::public.categorias,p_datos->'categorias') x WHERE x.id=t.id
    );

    UPDATE privado.estado_editor SET revision=estado.revision+1,
        ultimo_tianguis=ultimo_t, ultimo_comerciante=ultimo_c WHERE id;
    RETURN estado.revision+1;
END;
$$;

CREATE OR REPLACE FUNCTION public.cargar_mapa_visitante()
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
        'colonia', t.colonia, 'municipio', t.municipio,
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

COMMIT;
