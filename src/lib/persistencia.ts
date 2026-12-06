import { useEffect, useState } from 'react';
import { supabase } from './supabase';
import type { Proyecto, DistribucionTianguis, CategoriaComercial, RegistroComerciantes, Comerciante, Cuadra, Puesto, Tianguis, EjeComercial } from '../App';

// Contrato entre los objetos del editor y las columnas de PostgreSQL.
type Fila = Record<string, unknown> & { id: string };
type Datos = {
    categorias: Fila[]; comerciantes: Fila[]; tianguis: Fila[];
    ejes: Fila[]; cuadras: Fila[]; puestos: Fila[];
    ultimo_tianguis: number; ultimo_comerciante: number;
};
export type EditorNube = {
    proyecto: Proyecto; categorias: CategoriaComercial[];
    registro: RegistroComerciantes; ultimoTianguis: number; revision: number;
};
function hora(v: unknown): string | undefined { return typeof v === 'string' ? v.slice(0, 5) : undefined; }
const opcional = (v: unknown): string | undefined => typeof v === 'string' && v !== '' ? v : undefined;
const texto = (v: unknown): string => typeof v === 'string' ? v : '';
const lista = (v: unknown): string[] => Array.isArray(v) ? v as string[] : [];
const ordenar = (filas: Fila[]) => filas.sort((a,b) => a.id.localeCompare(b.id));
function perfil(p: Fila) {
    return { categoriaId: opcional(p.categoria_id), descripcionComercial: texto(p.descripcion_comercial),
        contactoComercial: texto(p.contacto_comercial), aceptaTarjeta: p.acepta_tarjeta === true,
        responsables: lista(p.responsables), productos: lista(p.productos) };
}
function perfilBD(p: Pick<Puesto, 'categoriaId'|'descripcionComercial'|'contactoComercial'|'aceptaTarjeta'|'responsables'|'productos'>) {
    return { categoria_id: p.categoriaId || null, descripcion_comercial: p.descripcionComercial ?? '',
        contacto_comercial: p.contactoComercial ?? '', acepta_tarjeta: !!p.aceptaTarjeta,
        responsables: p.responsables ?? [], productos: p.productos ?? [] };
}
export function decodificar(raw: unknown): EditorNube {
    const d = raw as Datos & { revision: number };
    if (!d || !Number.isSafeInteger(d.revision) || !Number.isSafeInteger(d.ultimo_tianguis) || !Number.isSafeInteger(d.ultimo_comerciante) ||
        ![d.categorias,d.comerciantes,d.tianguis,d.ejes,d.cuadras,d.puestos].every(Array.isArray)) {
        throw new Error('La base de datos devolvió una respuesta no válida.');
    }
    const categorias = d.categorias.map(c => ({ id:c.id, nombre:texto(c.nombre), color:texto(c.color) }));
    const comerciantes: Comerciante[] = d.comerciantes.map(c => ({ id:c.id, codigo:texto(c.codigo), nombre:texto(c.nombre), observaciones:texto(c.observaciones),
        ...perfil(c), aperturaHabitual:hora(c.apertura_habitual), cierreHabitual:hora(c.cierre_habitual) }));
    const distribuciones: DistribucionTianguis[] = [...d.tianguis].sort((a,b)=>Number(a.numero)-Number(b.numero)).map(t => ({
        tianguis: { id:t.id, codigo:texto(t.codigo), nombre:texto(t.nombre), descripcion:texto(t.descripcion), colonia:opcional(t.colonia), municipio:opcional(t.municipio), estado:t.estado as Tianguis['estado'], dias:lista(t.dias),
            apertura:hora(t.apertura) ?? '', cierre:hora(t.cierre) ?? '', vertices:t.vertices as Tianguis['vertices'],
            ejes:d.ejes.filter(e=>e.tianguis_id===t.id).map(e=>({id:e.id,codigo:texto(e.codigo),nombre:texto(e.nombre),vertices:e.vertices as EjeComercial['vertices']})).sort((a,b)=>a.codigo.length-b.codigo.length||a.codigo.localeCompare(b.codigo)) },
        anchoVisual:Number(t.ancho_visual),
        cuadras:d.cuadras.filter(c=>c.tianguis_id===t.id).map(c=>({
            id:c.id,ejeId:texto(c.eje_id),calle:texto(c.calle),entreInicio:texto(c.entre_inicio),entreFin:texto(c.entre_fin),
            tramo:c.tramo as Cuadra['tramo'],tipoCalle:c.tipo_calle as Cuadra['tipoCalle'],recorte:Number(c.recorte),
            anchoPerimetral:Number(c.ancho_perimetral),anchoCentral:Number(c.ancho_central),limitesCentrales:(c.limites_centrales??undefined) as Cuadra['limitesCentrales'],
            guiasManuales:(c.guias_manuales??null) as Cuadra['guiasManuales'],modoCentral:c.modo_central as Cuadra['modoCentral'],carrilesDesactivados:lista(c.carriles_desactivados) as Cuadra['carrilesDesactivados'],
            puestos:d.puestos.filter(p=>p.cuadra_id===c.id).map(p=>({ id:p.id,carril:p.carril as Puesto['carril'],desde:Number(p.desde),hasta:Number(p.hasta),
                partes:(p.partes??undefined) as Puesto['partes'],vertices:(p.vertices??undefined) as Puesto['vertices'],...perfil(p),
                comercianteId:opcional(p.comerciante_id),heredarComerciante:p.heredar_comerciante===true,nombreComercial:texto(p.nombre_comercial),
                fuenteHorario:p.fuente_horario as Puesto['fuenteHorario'],aperturaParticular:hora(p.apertura_particular),cierreParticular:hora(p.cierre_particular),activo:p.activo!==false }))
        }))
    }));
    if (distribuciones.some(d=>!d.tianguis.ejes?.length)) throw new Error('Un tianguis no tiene eje inicial. Revisa los datos antes de editar.');
    const [primera,...otras]=distribuciones;
    const proyecto: Proyecto = primera ? {...primera,otrosTianguis:otras} : {tianguis:null,cuadras:[],otrosTianguis:[],anchoVisual:1.75};
    return { proyecto,categorias,registro:{siguiente:d.ultimo_comerciante+1,datos:comerciantes},ultimoTianguis:d.ultimo_tianguis,revision:d.revision };
}
export function codificar(proyecto: Proyecto, categorias: CategoriaComercial[], registro: RegistroComerciantes, ultimoTianguis: number): Datos {
    const d: Datos = { categorias:ordenar(categorias.map(c=>({...c}))), comerciantes:ordenar(registro.datos.map(c=>({
        id:c.id,numero:Number(c.codigo.slice(4)),nombre:c.nombre,...perfilBD(c),observaciones:c.observaciones,
        apertura_habitual:c.aperturaHabitual||null,cierre_habitual:c.cierreHabitual||null
    }))), tianguis:[],ejes:[],cuadras:[],puestos:[],ultimo_tianguis:ultimoTianguis,ultimo_comerciante:registro.siguiente-1 };
    const todas = [...(proyecto.tianguis?[{tianguis:proyecto.tianguis,cuadras:proyecto.cuadras,anchoVisual:proyecto.anchoVisual}]:[]),...(proyecto.otrosTianguis??[])];
    for(const {tianguis:t,cuadras,anchoVisual} of todas) {
        d.tianguis.push({id:t.id,numero:Number(t.codigo.slice(1)),nombre:t.nombre,descripcion:t.descripcion,colonia:t.colonia??'',municipio:t.municipio??'',estado:t.estado,dias:t.dias,apertura:t.apertura,cierre:t.cierre,vertices:t.vertices,ancho_visual:anchoVisual??1.75});
        for(const e of t.ejes??[]) d.ejes.push({id:e.id,tianguis_id:t.id,codigo:e.codigo,nombre:e.nombre,vertices:e.vertices});
        for(const c of cuadras) {
            d.cuadras.push({id:c.id,tianguis_id:t.id,eje_id:c.ejeId,calle:c.calle??'',entre_inicio:c.entreInicio??'',entre_fin:c.entreFin??'',tramo:c.tramo,tipo_calle:c.tipoCalle,recorte:c.recorte,ancho_perimetral:c.anchoPerimetral,ancho_central:c.anchoCentral,limites_centrales:c.limitesCentrales??null,guias_manuales:c.guiasManuales??null,modo_central:c.modoCentral,carriles_desactivados:c.carrilesDesactivados});
            for(const p of c.puestos) {
                const fuente=p.fuenteHorario??(p.aperturaParticular&&p.cierreParticular?'particular':'tianguis');
                d.puestos.push({id:p.id,cuadra_id:c.id,carril:p.carril,desde:Math.max(0,p.desde),hasta:Math.min(1,p.hasta),partes:p.partes??null,vertices:p.vertices??null,
                    ...perfilBD(p),comerciante_id:p.comercianteId||null,heredar_comerciante:!!p.comercianteId&&!!p.heredarComerciante,nombre_comercial:p.nombreComercial??'',fuente_horario:fuente,
                    apertura_particular:fuente==='particular'?p.aperturaParticular??null:null,cierre_particular:fuente==='particular'?p.cierreParticular??null:null,activo:p.activo!==false});
            }
        }
    }
    ordenar(d.tianguis);ordenar(d.ejes);ordenar(d.cuadras);ordenar(d.puestos);
    return d;
}
export async function cargarEditor(): Promise<EditorNube> {
    const {data,error}=await supabase.rpc('cargar_editor');
    if(error) throw new Error(error.message);
    return decodificar(data);
}

let cambiosPendientes=false;
export function hayCambiosPendientes(){return cambiosPendientes;}
type EstadoGuardado = {tipo:'guardado'|'pendiente'|'guardando'|'error'|'conflicto'; mensaje:string};
export function useGuardadoNube(inicial:EditorNube, datos:Datos) {
    const textoActual=JSON.stringify(datos);
    const [c]=useState(()=>({revision:inicial.revision, guardado:JSON.stringify(codificar(inicial.proyecto,inicial.categorias,inicial.registro,inicial.ultimoTianguis)),actual:textoActual,ocupado:false,conflicto:false,vivo:false,temporizador:undefined as number|undefined}));
    const [estado,setEstado]=useState<EstadoGuardado>({tipo:'guardado',mensaje:'Guardado en Supabase'});
    function actualizar(e:EstadoGuardado){if(c.vivo)setEstado(e);}
    function cancelarTemporizador(){if(c.temporizador!==undefined){window.clearTimeout(c.temporizador);c.temporizador=undefined;}}
    async function guardar(){
        cancelarTemporizador();
        if(!c.vivo||c.ocupado||c.conflicto)return;
        if(c.actual===c.guardado){cambiosPendientes=false;actualizar({tipo:'guardado',mensaje:'Guardado en Supabase'});return;}
        c.ocupado=true;cambiosPendientes=true;
        const enviado=c.actual;
        actualizar({tipo:'guardando',mensaje:'Guardando en Supabase…'});
        try {
            const {data,error}=await supabase.rpc('guardar_editor',{p_revision:c.revision,p_datos:JSON.parse(enviado)});
            if(error){
                if(error.code==='40001'){c.conflicto=true;actualizar({tipo:'conflicto',mensaje:'Otra sesión modificó los datos. Los cambios de esta sesión no se han guardado. No recargues sin revisar.'});return;}
                throw new Error(error.message);
            }
            if(typeof data!=='number'||!Number.isSafeInteger(data))throw new Error('Respuesta de guardado no válida.');
            c.revision=data;c.guardado=enviado;
            cambiosPendientes=c.actual!==c.guardado;
            actualizar(cambiosPendientes?{tipo:'pendiente',mensaje:'Cambios pendientes…'}:{tipo:'guardado',mensaje:'Guardado en Supabase'});
            if(cambiosPendientes&&c.vivo)c.temporizador=window.setTimeout(()=>void guardar(),200);
        }catch(e){
            cambiosPendientes=true;
            actualizar({tipo:'error',mensaje:`No se guardaron los cambios: ${e instanceof Error?e.message:String(e)}`});
        }finally{c.ocupado=false;}
    }
    useEffect(()=>{
        c.vivo=true;
        const aviso=(e:BeforeUnloadEvent)=>{if(hayCambiosPendientes()){e.preventDefault();e.returnValue='';}};
        window.addEventListener('beforeunload',aviso);
        return()=>{c.vivo=false;cancelarTemporizador();window.removeEventListener('beforeunload',aviso);};
    },[]);
    useEffect(()=>{
        c.actual=textoActual;
        cambiosPendientes=c.ocupado||c.actual!==c.guardado;
        cancelarTemporizador();
        if(c.conflicto||c.ocupado)return;
        if(!cambiosPendientes){actualizar({tipo:'guardado',mensaje:'Guardado en Supabase'});return;}
        actualizar({tipo:'pendiente',mensaje:'Cambios pendientes…'});
        c.temporizador=window.setTimeout(()=>void guardar(),550);
        return cancelarTemporizador;
    },[textoActual]);
    function descargarPendientes(){
        const url=URL.createObjectURL(new Blob([c.actual],{type:'application/json'}));
        const a=document.createElement('a');a.href=url;a.download='marchantitos-cambios-pendientes.json';a.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
    return {estado,guardar,descargarPendientes};
}
